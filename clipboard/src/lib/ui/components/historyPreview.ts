import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import type ClipboardService from '../../../service.js';
import { Color, ColorSpace } from '../../common/color.js';
import { ItemType } from '../../common/constants.js';
import { Icon, loadIcon, outlineIcon } from '../../common/icons.js';
import { globToRegex } from '../../common/glob.js';
import { FilePreviewVisibility, Settings } from '../../common/settings.js';
import type { ClipboardEntry } from '../../database/database.js';
import { getEmojiCategories } from '../emojiPickerView.js';
import type { ClipboardItem } from '../items/clipboardItem.js';
import { CodeItem } from '../items/codeItem.js';
import { linkPreviewAllowed } from '../items/linkItem.js';
import { getLinkImagePath, tryGetLinkImage, tryGetMetadata } from '../../misc/link.js';
import { CodeLabel } from './codeLabel.js';
import { CodeInfo, ImageInfo, TextInfo } from './contentInfo.js';
import { countLines } from './previewDialog.js';
import { getFileType, getImageInfoAsync, ImagePreview, TextPreview, tryCreateFilePreview } from './contentPreview.js';

export function reveal(ext: ClipboardService, actor: St.Widget, offset = 0, scale = 1) {
	actor.remove_all_transitions();
	const duration = Math.min(165, ext.settings.get_int(Settings.DialogAnimationDuration));
	const animate = duration > 0 && St.Settings.get().enable_animations;
	actor.opacity = animate ? 130 : 255;
	actor.translation_y = animate ? offset : 0;
	actor.scale_x = actor.scale_y = animate ? scale : 1;
	if (animate) actor.ease({ opacity: 255, translationY: 0, scaleX: 1, scaleY: 1,
		duration, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
}

export function label(text: string, style_class = '', expand = false) {
	return new St.Label({ text, style_class, x_expand: expand, y_align: Clutter.ActorAlign.CENTER });
}

export function keyChips(key: string) {
	const box = new St.BoxLayout({ style_class: 'spotlight-kbd-group', y_align: Clutter.ActorAlign.CENTER });
	for (const part of key.trim().split(/\s+/))
		box.add_child(label(part, 'spotlight-kbd'));
	return box;
}

export function button(name: string, icon: Gio.Icon | '', run: () => void, key = '') {
	const box = new St.BoxLayout({ style_class: 'history-inline' });
	if (icon) box.add_child(new St.Icon({ gicon: icon, icon_size: 16 }));
	if (key || !icon) box.add_child(label(name, '', true));
	if (key) box.add_child(keyChips(key));
	const action = new St.Button({ child: box, accessible_name: name, can_focus: true, style_class: 'history-button' });
	action.connect('clicked', run);
	return action;
}

export function typeIcon(ext: ClipboardService, type: ItemType) {
	return new St.Icon({ gicon: loadIcon(ext, Icon[type === ItemType.Files ? 'File' : type]),
		icon_size: 16, style_class: 'history-' + type });
}

export function colors(text: string) {
	const color = Color.parse(text.trim());
	if (!color) return null;
	return {
		HEX: color.toColor(ColorSpace.Hex).toString().toUpperCase(),
		RGB: color.toColor(ColorSpace.Rgb).toString(),
		HSL: color.toColor(ColorSpace.Hsl).toString(),
	};
}

function paragraph(text: string) {
	const body = new St.Label({ text, min_width: 0 });
	body.clutter_text.line_wrap = true;
	body.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
	body.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
	return body;
}

function summary(entry: ClipboardEntry) {
	const { type, title, metadata, content } = entry;
	if (title) return title;
	if (type === ItemType.Image || type === ItemType.File)
		return Gio.File.new_for_uri(content).get_basename() || _(type);
	if (type === ItemType.Link && metadata && 'title' in metadata && metadata.title) return metadata.title;
	if (type === ItemType.Group || type === ItemType.Files) return _(type);
	return content.slice(0, 96).split('\n')[0] || _(type);
}

export function renderPreview(ext: ClipboardService, panel: St.BoxLayout, item: ClipboardItem,
	expanded: boolean, toggle: () => void, status: St.Label, refresh: () => void) {
	const entry = item.entry;
	const { type, content, metadata } = entry;
	const cancel = new Gio.Cancellable();
	const emoji = type === ItemType.Character && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(content);
	const name = emoji ? _('Emoji') : _(type);
	const head = new St.BoxLayout({ style_class: 'history-inline' });
	head.connect('destroy', () => cancel.cancel());
	const watch = (settings: Pick<Gio.Settings, 'connectObject'>) => {
		settings.connectObject('changed', refresh, head);
	};
	panel.add_child(head);
	if (expanded) head.add_child(button(_('Back'), Gio.ThemedIcon.new('view-restore-symbolic'), toggle));
	else head.add_child(typeIcon(ext, type));
	const contentTitle = (type === ItemType.Text || type === ItemType.Code) &&
		(!entry.title || content.trim() === entry.title.trim());
	const showCaption = !expanded && !contentTitle && (entry.title || !['Text', 'Group', 'Files', 'Color'].includes(type));
	const description = expanded || showCaption ? summary(entry) : '';
	const title = label(expanded && !contentTitle ? description : name, expanded ? 'history-title' : 'history-muted', true);
	head.add_child(title);
	head.add_child(expanded ? button(_('Back'), '', toggle, 'Esc') :
		button(_('Expand'), outlineIcon(ext, 'expand'), toggle));

	const visual = new St.Bin({ style_class: 'history-visual', y_expand: true, min_height: 0, clip_to_allocation: true });
	panel.add_child(visual);
	let caption: St.Label | null = null;
	if (showCaption) {
		caption = label(description, 'history-title');
		if (type === ItemType.Text || type === ItemType.Group) panel.insert_child_at_index(caption, 1);
		else panel.add_child(caption);
	}
	const info = (key: string, value: string) => {
		const row = new St.BoxLayout({ style_class: 'history-inline' });
		panel.add_child(row);
		row.add_child(label(key, 'history-muted', true));
		const result = label(value);
		row.add_child(result);
		return result;
	};
	const scroll = (actor: St.Widget) => {
		const view = new St.ScrollView({ x_expand: true, y_expand: true, hscrollbar_policy: St.PolicyType.NEVER,
			vscrollbar_policy: St.PolicyType.AUTOMATIC, overlay_scrollbars: true, min_height: 0 });
		const box = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, style_class: 'history-lines' });
		box.add_child(actor);
		view.set_child(box);
		visual.child = view;
		return view;
	};
	let updateText: ((next: ClipboardEntry) => void) | null = null;
	const failed = (error: unknown) => {
		if (!cancel.is_cancelled()) ext.logger.error(error);
	};
	status.text = expanded ? name : _('Clipboard');
	switch (type) {
		case ItemType.Image: {
			const file = Gio.File.new_for_uri(content);
			if (!file.is_native()) break;
			const imageSettings = ext.settings.get_child('image-item');
			watch(imageSettings);
			const image = new ImagePreview(ext, file);
			image.backgroundSize = imageSettings.get_enum('background-size');
			const imageBox = new St.Widget({ layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true });
			imageBox.add_child(image);
			visual.child = imageBox;
			const size = expanded ? null : info(_('Dimensions'), '…');
			const bytes = expanded ? null : info(_('Size'), '…');
			getImageInfoAsync(ext, file, cancel).then(data => {
				if (cancel.is_cancelled()) return;
				const dimensions = data.exists ? data.width + ' × ' + data.height + ' px' : _('Unavailable');
				const length = data.exists ? GLib.format_size(data.size) : '—';
				if (data.exists && imageSettings.get_boolean('show-image-info')) {
					const details = new ImageInfo(data.size, data.width, data.height);
					details.y_align = Clutter.ActorAlign.END;
					imageBox.add_child(details);
				}
				if (size && bytes) {
					size.text = dimensions;
					bytes.text = length;
				} else status.text = dimensions + '  ·  ' + length;
			}).catch(failed);
			break;
		}
		case ItemType.Code: {
			const language = metadata && 'language' in metadata ? metadata.language : null;
			const settings = ext.settings.get_child('code-item');
			watch(settings);
			ext.settings.connectObject('changed::tab-width', refresh, head);
			const detection = item instanceof CodeItem ? item.languageDetection : null;
			const code = new CodeLabel(ext, { code: content.slice(0, expanded ? 65536 : 2048), language,
				style_class: 'history-code', tabWidth: ext.settings.get_int('tab-width'),
				showLineNumbers: settings.get_boolean('show-line-numbers'),
				syntaxHighlighting: !detection && settings.get_boolean('syntax-highlighting') }, expanded);
			detection?.then(() => {
				if (!cancel.is_cancelled())
					code.syntaxHighlighting = settings.get_boolean('syntax-highlighting');
			});
			code.connect('notify::language', () => {
				if (cancel.is_cancelled() || !code.language) return;
				const current = entry.metadata && 'language' in entry.metadata ? entry.metadata.language : null;
				if (!current) entry.metadata = { ...entry.metadata, language: code.language };
			});
			code.clutter_text.line_wrap = true;
			scroll(code);
			if (settings.get_boolean('show-code-info'))
				panel.add_child(new CodeInfo(content, settings.get_enum('text-count-mode'), language?.name ?? null));
			const lines = String(countLines(content));
			if (expanded) status.text = (language?.name || name) + '  ·  ' + lines + ' ' + _('lines');
			else {
				info(_('Language'), language?.name || '—');
				info(_('Lines'), lines);
			}
			break;
		}
		case ItemType.Text: {
			const settings = ext.settings.get_child('text-item');
			watch(settings);
			ext.settings.connectObject('changed::tab-width', refresh, head);
			const spaces = ' '.repeat(ext.settings.get_int('tab-width'));
			const format = (value: string) => value.slice(0, expanded ? 65536 : 2048).replaceAll('\t', spaces);
			const body = paragraph(format(content));
			const view = scroll(body);
			const counts = settings.get_boolean('show-text-info')
				? new TextInfo(content, settings.get_enum('text-count-mode')) : null;
			if (counts) panel.add_child(counts);
			if (!expanded) info(_('Format'), _('Plain text'));
			if (!expanded && !entry.title && entry.datetime) {
				updateText = next => {
					body.text = format(next.content);
					view.vadjustment.value = 0;
					if (counts) counts.text = next.content;
					if (copied) copied.text = next.datetime?.to_local()?.format('%x  %H:%M') || '—';
					reveal(ext, panel);
				};
			}
			break;
		}
		case ItemType.Link: {
			const link = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, style_class: 'history-link' });
			link.add_child(typeIcon(ext, type));
			link.add_child(label(content.split('/')[2] || content, 'history-title'));
			const settings = ext.settings.get_child('link-item');
			watch(settings);
			const allowed = linkPreviewAllowed(settings, content);
			if (allowed && metadata && 'description' in metadata && metadata.description)
				link.add_child(paragraph(metadata.description.slice(0, 1024)));
			if (allowed && (!metadata || ('description' in metadata && !metadata.title && !metadata.description && !metadata.image))) {
				const load = button(_('Load link details'), '', () => {
					load.reactive = false;
					const url = content.trim();
					tryGetMetadata(ext, url, cancel).then(result => {
						if (cancel.is_cancelled()) return;
						load.reactive = true;
						if (entry.content.trim() === url && entry.metadata === metadata &&
							linkPreviewAllowed(settings, url) && (result.title || result.description || result.image))
							entry.metadata = result;
					}).catch(failed);
				});
				link.add_child(load);
			}

			link.add_child(paragraph(content));
			const layout = new St.BoxLayout({ orientation: settings.get_enum('link-preview-orientation'),
				x_expand: true, y_expand: true });
			layout.add_child(link);
			if (allowed && settings.get_boolean('show-link-preview-image') &&
				metadata && 'image' in metadata && metadata.image) {
				const imageUrl = metadata.image;
				const local = Gio.File.new_for_uri(imageUrl);
				const cached = local.is_native() ? local : getLinkImagePath(ext, imageUrl);
				const showImage = (file: Gio.File) => {
					const image = new ImagePreview(ext, file);
					image.backgroundSize = settings.get_enum('link-preview-image-background-size');
					image.set_size(150, 110);
					layout.insert_child_at_index(image, 0);
				};
				const offerDownload = () => {
					if (cancel.is_cancelled() || !/^https?:\/\//i.test(imageUrl) ||
						!linkPreviewAllowed(settings, imageUrl)) return;
					const load = button(_('Load preview image'), '', () => {
						load.reactive = false;
						tryGetLinkImage(ext, imageUrl, cancel).then(file => {
							if (cancel.is_cancelled()) return;
							if (!file) {
								load.reactive = true;
								return;
							}
							showImage(file);
							load.destroy();
						}).catch(failed);
					});
					link.add_child(load);
				};
				if (cached) {
					cached.query_info_async('standard::type', Gio.FileQueryInfoFlags.NONE,
						GLib.PRIORITY_DEFAULT, cancel).then(() => {
						if (!cancel.is_cancelled()) showImage(cached);
					}).catch(offerDownload);
				} else offerDownload();
			}
			scroll(layout);
			if (!expanded) info(_('Protocol'), content.split(':')[0]!.toUpperCase());
			break;
		}
		case ItemType.Color: {
			const values = colors(content);
			if (!values) break;
			const rgb = Color.parse(values.HEX)!;
			const dark = rgb.luminance() < 0.179;
			const swatch = label(values.HEX, 'history-swatch');
			swatch.x_align = Clutter.ActorAlign.CENTER;
			visual.style = 'background-color: ' + values.HEX.slice(0, 7) + '; color: ' + (dark ? 'white' : 'black') + ';';
			visual.child = swatch;
			if (!expanded) {
				info('RGB', values.RGB);
				info('HSL', values.HSL);
				info(_('Opacity'), Math.round(rgb.alpha * 100) + '%');
			}
			break;
		}
		case ItemType.Character: {
			const glyph = label(content.trim(), 'history-glyph');
			glyph.x_align = Clutter.ActorAlign.CENTER;
			visual.child = glyph;
			const characterSettings = ext.settings.get_child('character-item');
			watch(characterSettings);
			const points = Array.from(content.trim(), c => 'U+' + c.codePointAt(0)!.toString(16).toUpperCase()).join(' ');
			if (expanded) {
				if (characterSettings.get_boolean('show-unicode')) status.text = points;
			} else {
				const unicode = info('Unicode', points);
				unicode.get_parent()!.visible = characterSettings.get_boolean('show-unicode');
				if (emoji && ext.workerClient?.isAvailable) ext.workerClient.queryEmojis({
					mode: 'emoji', category: 'all', skinTone: 0, query: content.trim(), limit: 1,
				}).then(({ items }) => {
					const match = items[0];
					if (cancel.is_cancelled() || !match || match.group === undefined) return;
					const spanish = GLib.get_language_names()[0]?.startsWith('es');
					if (caption) caption.text = (spanish && match.esName) || match.name;
					const group = getEmojiCategories().find(c => c.id === String(match.group));
					if (group) info(_('Category'), group.tooltip);
				}).catch(failed);
			}
			break;
		}
		case ItemType.File: {
			const file = Gio.File.new_for_uri(content);
			const folder = file.get_parent();
			if (folder && !expanded) info(_('Location'), folder.get_basename() || folder.get_uri());
			visual.child = new St.Icon({ icon_name: 'text-x-generic-symbolic', icon_size: 56 });
			const settings = ext.settings.get_child('file-item');
			settings.connectObject('changed::file-preview-visibility', refresh,
				'changed::file-preview-types', refresh, 'changed::file-preview-exclusion-patterns', refresh,
				'changed::background-size', refresh, head);
			const visibility = settings.get_enum('file-preview-visibility');
			let details: St.Label | null = null;
			if (file.is_native() && !expanded) {
				details = info(_('File'), '…');
				details.get_parent()!.visible =
					visibility === FilePreviewVisibility.FileInfoOnly ||
					visibility === FilePreviewVisibility.FilePreviewAndFileInfo;
				const target = details;
				file.query_info_async('standard::size,standard::content-type', Gio.FileQueryInfoFlags.NONE,
					GLib.PRIORITY_DEFAULT, cancel).then(data => {
					if (cancel.is_cancelled()) return;
					const mime = data.get_content_type();
					target.text = (mime ? Gio.content_type_get_description(mime) + ' · ' : '') + GLib.format_size(data.get_size());
				}).catch(() => {
					if (!cancel.is_cancelled()) target.text = _('Unavailable');
				});
			}
			const showFallback = () => {
				if (!cancel.is_cancelled() && details && visibility === FilePreviewVisibility.FilePreviewOrFileInfo)
					details.get_parent()!.visible = true;
			};
			if (!file.is_native() || visibility === FilePreviewVisibility.Hidden ||
				visibility === FilePreviewVisibility.FileInfoOnly) break;
			const patterns = settings.get_strv('file-preview-exclusion-patterns');
			try {
				if (patterns.length > 0 && new RegExp(globToRegex(...patterns)).test(content)) {
					showFallback();
					break;
				}
			} catch {
				// Invalid historical patterns do not prevent previews.
			}
			getFileType(file).then(async ([kind, thumbnail]) => {
				if (cancel.is_cancelled()) return;
				const preview = await tryCreateFilePreview(ext, file, kind, thumbnail, cancel);
				if (!preview) return showFallback();
				if (cancel.is_cancelled()) return preview.destroy();
				if (preview instanceof ImagePreview) preview.backgroundSize = settings.get_enum('background-size');
				if (preview instanceof TextPreview) {
					const syncText = () => {
						preview.syntaxHighlighting = settings.get_boolean('syntax-highlighting');
						preview.showLineNumbers = settings.get_boolean('show-line-numbers');
						preview.tabWidth = ext.settings.get_int('tab-width');
					};
					settings.connectObject('changed::syntax-highlighting', syncText,
						'changed::show-line-numbers', syncText, preview);
					ext.settings.connectObject('changed::tab-width', syncText, preview);
					syncText();
				}
				visual.child?.destroy();
				visual.child = preview;
			}).catch(error => { showFallback(); failed(error); });
			break;
		}
		case ItemType.Files:
		case ItemType.Group: {
			const rows = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, style_class: 'history-lines' });
			const members = type === ItemType.Files
				? content.split('\n').filter(Boolean).map(uri => ({
					type: ItemType.File, title: Gio.File.new_for_uri(uri).get_basename(), content: uri,
				}))
				: metadata && 'items' in metadata && Array.isArray(metadata.items) ? metadata.items : [];
			for (const [index, member] of members.entries()) {
				if (!member || typeof member.content !== 'string' || !Object.hasOwn(ItemType, member.type)) continue;
				const color = member.type === ItemType.Color ? colors(member.content) : null;
				const row = new St.BoxLayout({ style_class: 'history-inline history-member' });
				row.add_child(label(String(index + 1), 'history-muted'));
				if (member.type === ItemType.Image && member.content.startsWith('file://')) {
					const image = new ImagePreview(ext, Gio.File.new_for_uri(member.content));
					image.set_size(48, 32);
					image.x_expand = false;
					row.add_child(image);
				} else if (color) {
					row.add_child(new St.Widget({ style: 'background-color: ' + color.HEX.slice(0, 7) +
						'; width: 40px; height: 30px; border-radius: 6px;' }));
				} else row.add_child(typeIcon(ext, member.type));
				row.add_child(label(member.title || member.content.slice(0, 100).split('\n')[0]!, '', true));
				rows.add_child(row);
			}
			scroll(rows);
			if (!expanded) info(_('Items'), String(members.length));
			break;
		}
	}
	const copied = !expanded && entry.datetime && type !== ItemType.Color
		? info(_('Copied'), entry.datetime.to_local()?.format('%x  %H:%M') || '—') : null;
	reveal(ext, panel, 0, expanded ? 0.96 : 1);
	return { visual, updateText };
}
