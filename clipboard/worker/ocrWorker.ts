import { CString, FFIType, dlopen } from 'bun:ffi';

const OCR_PROTO_PREFIX = 'SPOTLIGHT_OCR:';

type OcrChildRequest =
	| { op: 'shutdown' }
	| {
			id: number;
			filePath: string;
			langs: string;
			tessdataDir: string | null;
	  };

type OcrChildResponse =
	| { op: 'shutdown-ok' }
	| { id: number; ok: true; text: string }
	| { id: number; ok: false; fatal: boolean; error: string };

const LEPT_DEFS = {
	pixRead: { args: [FFIType.cstring], returns: FFIType.ptr },
	pixDestroy: { args: [FFIType.ptr], returns: FFIType.void },
} as const;

const TESS_DEFS = {
	TessBaseAPICreate: { args: [], returns: FFIType.ptr },
	TessBaseAPIDelete: { args: [FFIType.ptr], returns: FFIType.void },
	TessBaseAPIInit3: { args: [FFIType.ptr, FFIType.cstring, FFIType.cstring], returns: FFIType.i32 },
	TessBaseAPISetImage2: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
	TessBaseAPISetPageSegMode: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.void },
	TessBaseAPIGetUTF8Text: { args: [FFIType.ptr], returns: FFIType.ptr },
	TessDeleteText: { args: [FFIType.ptr], returns: FFIType.void },
	TessBaseAPIClear: { args: [FFIType.ptr], returns: FFIType.void },
} as const;

type LeptLib = ReturnType<typeof dlopen<typeof LEPT_DEFS>>;
type TessLib = ReturnType<typeof dlopen<typeof TESS_DEFS>>;

let lept: LeptLib | null = null;
let tess: TessLib | null = null;
let api: ReturnType<TessLib['symbols']['TessBaseAPICreate']> | null = null;
let currentKey: string | null = null;

function openFirst<T extends Parameters<typeof dlopen>[1]>(paths: string[], defs: T) {
	for (const path of paths) {
		try {
			return dlopen(path, defs);
		} catch {
			// Try next candidate library name
		}
	}
	return null;
}

function disposeApi(): void {
	if (api && tess) {
		try {
			tess.symbols.TessBaseAPIDelete(api);
		} catch {
			// Ignore teardown error
		}
	}
	api = null;
	currentKey = null;
}

function disposeAll(): void {
	disposeApi();
	try {
		tess?.close();
	} catch {
		// Ignore close error
	}
	try {
		lept?.close();
	} catch {
		// Ignore close error
	}
	tess = null;
	lept = null;
}

function ensureLoaded(): boolean {
	if (lept && tess) return true;

	lept = openFirst(['/usr/lib/libleptonica.so.6', 'libleptonica.so.6', 'libleptonica.so'], LEPT_DEFS);
	tess = openFirst(['/usr/lib/libtesseract.so.5', 'libtesseract.so.5', 'libtesseract.so'], TESS_DEFS);
	if (!lept || !tess) {
		disposeAll();
		return false;
	}
	return true;
}

function ensureApi(tessdataDir: string | null, langs: string): boolean {
	const key = `${tessdataDir ?? ''}\0${langs}`;
	if (api && currentKey === key) return true;

	disposeApi();
	const instance = tess!.symbols.TessBaseAPICreate();
	if (!instance) return false;

	const datapathBuf = tessdataDir ? Buffer.from(`${tessdataDir}\0`) : null;
	const rc = tess!.symbols.TessBaseAPIInit3(instance, datapathBuf, Buffer.from(`${langs}\0`));
	if (rc !== 0) {
		tess!.symbols.TessBaseAPIDelete(instance);
		return false;
	}

	tess!.symbols.TessBaseAPISetPageSegMode(instance, 3);
	api = instance;
	currentKey = key;
	return true;
}

function writeMessage(msg: OcrChildResponse): void {
	process.stdout.write(`${OCR_PROTO_PREFIX}${JSON.stringify(msg)}\n`);
}

function handleLine(line: string): boolean {
	if (!line.trim()) return false;

	let msg: OcrChildRequest;
	try {
		msg = JSON.parse(line) as OcrChildRequest;
	} catch {
		return false;
	}

	if (!msg || typeof msg !== 'object') return false;
	if ('op' in msg && msg.op === 'shutdown') {
		disposeAll();
		writeMessage({ op: 'shutdown-ok' });
		return true;
	}

	const { id, filePath, langs, tessdataDir } = msg as Exclude<OcrChildRequest, { op: 'shutdown' }>;
	try {
		if (!ensureLoaded()) {
			writeMessage({ id, ok: false, fatal: true, error: 'Failed to load libtesseract/libleptonica' });
			return false;
		}
		if (!ensureApi(tessdataDir, langs)) {
			writeMessage({ id, ok: false, fatal: false, error: 'TessBaseAPIInit3 failed' });
			return false;
		}

		const pix = lept!.symbols.pixRead(Buffer.from(`${filePath}\0`));
		if (!pix) {
			writeMessage({ id, ok: true, text: '' });
			return false;
		}

		try {
			tess!.symbols.TessBaseAPISetImage2(api!, pix);
			const txtPtr = tess!.symbols.TessBaseAPIGetUTF8Text(api!);
			const text = txtPtr ? new CString(txtPtr).toString() : '';
			if (txtPtr) tess!.symbols.TessDeleteText(txtPtr);
			tess!.symbols.TessBaseAPIClear(api!);
			writeMessage({ id, ok: true, text });
		} finally {
			const pixPtr = new BigUint64Array([BigInt(pix)]);
			lept!.symbols.pixDestroy(pixPtr);
		}
	} catch (err) {
		writeMessage({ id, ok: false, fatal: false, error: String(err) });
	}
	return false;
}

async function main(): Promise<void> {
	const reader = Bun.stdin.stream().getReader();
	const decoder = new TextDecoder();
	let buffer = '';
	let shouldExit = false;

	try {
		while (!shouldExit) {
			const { value, done } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });

			let newlineIndex = buffer.indexOf('\n');
			while (newlineIndex !== -1) {
				const line = buffer.slice(0, newlineIndex);
				buffer = buffer.slice(newlineIndex + 1);
				if (handleLine(line)) {
					shouldExit = true;
					break;
				}
				newlineIndex = buffer.indexOf('\n');
			}
		}

		if (!shouldExit) {
			buffer += decoder.decode();
			if (buffer.trim()) handleLine(buffer);
		}
	} finally {
		disposeAll();
	}
	process.exit(0);
}

main().catch((err) => {
	process.stderr.write(`${String(err)}\n`);
	process.exit(1);
});
