// SPDX-License-Identifier: GPL-3.0-or-later
// Keep an explicit layout choice across both launcher configurations.
export function homeViewEnabled(settings) {
    return settings.get_user_value('home-view-enabled')?.get_boolean() ??
        !settings.get_boolean('clipboard-enabled');
}
