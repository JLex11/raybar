// Spotlight: theme and appearance decision logic
// SPDX-License-Identifier: GPL-3.0-or-later

// Decides whether to use the light theme based on user preference and the
// system color scheme when preference is set to default.
export function shouldUseLightTheme(settings, ifaceSettings) {
    const pref = settings.get_string('theme-preference');
    if (pref === 'light')
        return true;
    if (pref === 'dark')
        return false;
    const scheme = ifaceSettings.get_string('color-scheme');
    return scheme === 'prefer-light';
}

// Applies or removes the theme-light class on the content container.
export function applyTheme(content, settings, ifaceSettings) {
    if (shouldUseLightTheme(settings, ifaceSettings))
        content.add_style_class_name('theme-light');
    else
        content.remove_style_class_name('theme-light');
}

// Applies theme, compact-providers class, dynamic opacity, and blur settings.
export function applyAppearance(popup, settings, ifaceSettings) {
    const content = popup._content;
    if (!content)
        return;

    const isLight = shouldUseLightTheme(settings, ifaceSettings);
    applyTheme(content, settings, ifaceSettings);

    if (settings.get_boolean('compact-providers'))
        content.add_style_class_name('compact-providers');
    else
        content.remove_style_class_name('compact-providers');

    const isRaycastAccent = settings.get_string('accent-style') === 'raycast';
    if (isRaycastAccent)
        content.add_style_class_name('accent-raycast');
    else
        content.remove_style_class_name('accent-raycast');

    if (popup._actionPanel) {
        if (isLight)
            popup._actionPanel.add_style_class_name('theme-light');
        else
            popup._actionPanel.remove_style_class_name('theme-light');
        if (isRaycastAccent)
            popup._actionPanel.add_style_class_name('accent-raycast');
        else
            popup._actionPanel.remove_style_class_name('accent-raycast');
    }

    if (popup._actionBar)
        popup._actionBar.visible = !popup._compact && popup._headerBar.visible && settings.get_boolean('show-action-bar');
    if (isLight)
        popup._quickModes.add_style_class_name('theme-light');
    else
        popup._quickModes.remove_style_class_name('theme-light');

    applySurface(popup, settings, isLight);
}

export function applySurface(popup, settings, isLight = popup._content.has_style_class_name('theme-light')) {
    const content = popup._content;
    const radius = popup._compact ? 30 : Math.max(0, Math.min(40, settings.get_int('corner-radius')));
    const liquidGlass = settings.get_boolean('liquid-glass-enabled');
    if (liquidGlass) {
        content.add_style_class_name('spotlight-liquid-glass');
        content.add_style_class_name('bms-popup-blur-target');
        content.remove_style_class_name('bms-popup-blur-skip');
        content.set_style(`border-radius: ${radius}px;`);
        if (popup._blurEffect?.enabled) {
            popup._blurEffect.enabled = false;
            popup._blurEffect.clearResources();
        }
        if (popup._blurBackground)
            popup._blurBackground.visible = false;
        return;
    }

    content.remove_style_class_name('spotlight-liquid-glass');
    content.remove_style_class_name('bms-popup-blur-target');
    content.add_style_class_name('bms-popup-blur-skip');

    const opacity = Math.max(0.2, Math.min(1.0, settings.get_int('background-opacity') / 100));
    const rgb = isLight ? '246, 246, 248' : '28, 28, 30';
    content.set_style(`background-color: rgba(${rgb}, ${opacity.toFixed(2)}); border-radius: ${radius}px;`);

    if (popup._blurEffect) {
        const blurEnabled = settings.get_boolean('blur-enabled');
        popup._blurEffect.enabled = blurEnabled;
        popup._blurEffect.radius = settings.get_int('blur-radius');
        popup._blurEffect.cornerRadius = radius;
        if (!blurEnabled)
            popup._blurEffect.clearResources();
        if (popup._blurBackground)
            popup._blurBackground.visible = blurEnabled;
    }
}
