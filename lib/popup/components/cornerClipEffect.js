// Spotlight: GLSL rounded-corner clip effect for the blur background actor
// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

const CORNER_DECLARATIONS = /* glsl */`
uniform vec2 actorSize;
uniform float cornerRadius;
`;

const CORNER_CODE = /* glsl */`
    vec2 p = cogl_tex_coord0_in.xy * actorSize;
    vec2 halfSize = actorSize * 0.5;
    float r = min(cornerRadius, min(halfSize.x, halfSize.y));
    vec2 q = abs(p - halfSize) - halfSize + vec2(r);
    float dist = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - r;
    float alpha = 1.0 - smoothstep(-0.5, 0.5, dist);
    cogl_color_out *= alpha;
`;

export const SpotlightCornerClipEffect = GObject.registerClass(
    {GTypeName: 'SpotlightCornerClipEffect'},
    class SpotlightCornerClipEffect extends Clutter.ShaderEffect {
        vfunc_get_static_snippet() {
            return Cogl.Snippet.new(
                Cogl.SnippetHook.FRAGMENT,
                CORNER_DECLARATIONS,
                CORNER_CODE,
            );
        }

        update(width, height, radius) {
            if (width <= 0 || height <= 0)
                return;
            this.set_uniform_float('actorSize', 2, [width, height]);
            this.set_uniform_float('cornerRadius', 1, [radius]);
            this.queue_repaint();
        }
    },
);
