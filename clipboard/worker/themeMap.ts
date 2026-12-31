// https://gitlab.gnome.org/GNOME/gtksourceview/-/blob/master/data/styles/Adwaita-dark.xml
// https://gitlab.gnome.org/GNOME/gtksourceview/-/blob/master/data/styles/Adwaita.xml
export const Colors: Record<string, string> = {
	'blue_1': '#99C1F1',
	'blue_2': '#62A0EA',
	'blue_3': '#3584E4',
	'blue_4': '#1C71D8',
	'blue_5': '#1A5FB4',
	'blue_6': '#1B497E',
	'blue_7': '#193D66',
	'brown_1': '#CDAB8F',
	'brown_2': '#B5835A',
	'brown_3': '#986A44',
	'brown_4': '#865E3C',
	'brown_5': '#63452C',
	'chameleon_3': '#4E9A06',
	'dark_1': '#777777',
	'dark_2': '#5E5E5E',
	'dark_3': '#505050',
	'dark_4': '#3D3D3D',
	'dark_5': '#242424',
	'dark_6': '#121212',
	'dark_7': '#000000',
	'green_1': '#8FF0A4',
	'green_2': '#57E389',
	'green_3': '#33D17A',
	'green_4': '#2EC27E',
	'green_5': '#26A269',
	'green_6': '#1F7F56',
	'green_7': '#1C6849',
	'libadwaita-dark': '#1d1d20',
	'libadwaita-dark-alt': '#242428',
	'light_1': '#FFFFFF',
	'light_2': '#FCFCFC',
	'light_3': '#F6F5F4',
	'light_4': '#DEDDDA',
	'light_5': '#C0BFBC',
	'light_6': '#B0AFAC',
	'light_7': '#9A9996',
	'orange_1': '#FFBE6F',
	'orange_2': '#FFA348',
	'orange_3': '#FF7800',
	'orange_4': '#E66100',
	'orange_5': '#C64600',
	'purple_1': '#DC8ADD',
	'purple_2': '#C061CB',
	'purple_3': '#9141AC',
	'purple_4': '#813D9C',
	'purple_5': '#613583',
	'red_1': '#F66151',
	'red_2': '#ED333B',
	'red_3': '#E01B24',
	'red_4': '#C01C28',
	'red_5': '#A51D2D',
	'teal_1': '#93DDC2',
	'teal_2': '#5BC8AF',
	'teal_3': '#33B2A4',
	'teal_4': '#26A1A2',
	'teal_5': '#218787',
	'violet_2': '#7D8AC7',
	'violet_3': '#6362C8',
	'violet_4': '#4E57BA',
	'yellow_1': '#F9F06B',
	'yellow_2': '#F8E45C',
	'yellow_3': '#F6D32D',
	'yellow_4': '#F5C211',
	'yellow_5': '#E5A50A',
	'yellow_6': '#D38B09',
};

type StyleEntry = Record<string, string>;

// https://highlightjs.readthedocs.io/en/latest/css-classes-reference.html
const Dark: Record<string, StyleEntry> = {
	// General purpose
	'keyword': { fgcolor: 'orange_2', weight: 'bold' },
	'built_in': { fgcolor: 'teal_2', weight: 'bold' },
	'type': { fgcolor: 'teal_2', weight: 'bold' },
	'literal': { fgcolor: 'violet_2' },
	'number': { fgcolor: 'violet_2' },
	'operator': {},
	'punctuation': {},
	'property': { fgcolor: 'orange_2', weight: 'bold' },
	'regexp': { fgcolor: 'teal_2' },
	'string': { fgcolor: 'teal_2' },
	'char.escape_': { fgcolor: 'red_1' },
	'subst': { fgcolor: 'orange_4' },
	'symbol': {},
	'class': {},
	'function': {},
	'variable': { fgcolor: 'teal_2', weight: 'bold' },
	'variable.language_': { fgcolor: 'orange_2', weight: 'bold' },
	'variable.constant_': {},
	'title': {},
	'title.class_': {},
	'title.class_.inherited__': {},
	'title.function_': {},
	'title.function_.invoke__': {},
	'params': {},
	'comment': { fgcolor: 'dark_1' },
	'doctag': { fgcolor: 'light_7' },
	// Meta
	'meta': { fgcolor: 'violet_2' },
	'meta.prompt': { fgcolor: 'yellow_4' },
	// Tags, attributes, configs
	'section': { fgcolor: 'teal_3', weight: 'bold' },
	'tag': { fgcolor: 'teal_3' },
	'name': { fgcolor: 'teal_3' },
	'attr': { fgcolor: 'orange_3' },
	'attribute': { fgcolor: 'orange_3' },
	// Text markup
	'bullet': { fgcolor: 'orange_4', weight: 'bold' },
	'code': { fgcolor: 'violet_2' },
	'emphasis': { style: 'italic' },
	'strong': { weight: 'bold' },
	'formula': {},
	'link': { underline: 'single' },
	'quote': { fgcolor: 'dark_1' },
	// Css
	'selector-tag': { fgcolor: 'teal_3' },
	'selector-id': { fgcolor: 'teal_3', weight: 'bold' },
	'selector-class': { fgcolor: 'chameleon_3' },
	'selector-attr': { fgcolor: 'teal_3' },
	'selector-pseudo': { fgcolor: 'violet_2', weight: 'bold' },
	// Templates
	'template-tag': { fgcolor: 'violet_2' },
	'template-variable': { fgcolor: 'violet_2' },
	// Diff
	'addition': { fgcolor: 'teal_3' },
	'deletion': { fgcolor: 'red_1' },
};

const Light: Record<string, StyleEntry> = {
	// General purpose
	'keyword': { fgcolor: 'orange_5', weight: 'bold' },
	'built_in': { fgcolor: 'teal_5', weight: 'bold' },
	'type': { fgcolor: 'teal_5', weight: 'bold' },
	'literal': { fgcolor: 'violet_4' },
	'number': { fgcolor: 'violet_4' },
	'operator': {},
	'punctuation': {},
	'property': { fgcolor: 'orange_5', weight: 'bold' },
	'regexp': { fgcolor: 'teal_5' },
	'string': { fgcolor: 'teal_5' },
	'char.escape_': { fgcolor: 'red_2' },
	'subst': { fgcolor: 'orange_5' },
	'symbol': {},
	'class': {},
	'function': {},
	'variable': { fgcolor: 'teal_5', weight: 'bold' },
	'variable.language_': { fgcolor: 'orange_5', weight: 'bold' },
	'variable.constant_': {},
	'title': {},
	'title.class_': {},
	'title.class_.inherited__': {},
	'title.function_': {},
	'title.function_.invoke__': {},
	'params': {},
	'comment': { fgcolor: 'dark_1' },
	'doctag': { fgcolor: 'dark_3' },
	// Meta
	'meta': { fgcolor: 'violet_4' },
	'meta.prompt': { fgcolor: 'yellow_6' },
	// Tags, attributes, configs
	'section': { fgcolor: 'teal_5', weight: 'bold' },
	'tag': { fgcolor: 'teal_5' },
	'name': { fgcolor: 'teal_5' },
	'attr': { fgcolor: 'orange_5' },
	'attribute': { fgcolor: 'orange_5' },
	// Text markup
	'bullet': { fgcolor: 'orange_5', weight: 'bold' },
	'code': { fgcolor: 'violet_4' },
	'emphasis': { style: 'italic' },
	'strong': { weight: 'bold' },
	'formula': {},
	'link': { underline: 'single' },
	'quote': { fgcolor: 'dark_1' },
	// Css
	'selector-tag': { fgcolor: 'teal_5' },
	'selector-id': { fgcolor: 'teal_5', weight: 'bold' },
	'selector-class': { fgcolor: 'chameleon_3' },
	'selector-attr': { fgcolor: 'teal_5' },
	'selector-pseudo': { fgcolor: 'violet_4', weight: 'bold' },
	// Templates
	'template-tag': { fgcolor: 'violet_4' },
	'template-variable': { fgcolor: 'violet_4' },
	// Diff
	'addition': { fgcolor: 'teal_4' },
	'deletion': { fgcolor: 'red_1' },
};

export function escapeMarkup(text: string): string {
	return text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');
}

/**
 * Applies a theme to highlight.js output, returning Pango markup attributes.
 */
export function applyTheme(light: boolean, highlighted: string): string {
	const theme = light ? Light : Dark;
	return highlighted.replace(/class="([^"]*)"/gm, (_, classes: string) => {
		if (!classes.startsWith('hljs-')) return '';

		const id = classes.substring(5).replace(' ', '.');
		const style = theme[id];
		if (style) {
			return Object.entries(style)
				.map(([key, value]) => {
					const resolved = Colors[value] ?? value;
					return `${key}="${resolved}"`;
				})
				.join(' ');
		}

		return '';
	});
}
