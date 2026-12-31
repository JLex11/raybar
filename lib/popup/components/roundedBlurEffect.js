// Spotlight: rounded-corner Dual Kawase background blur effect
// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';

// Mutter 48 renamed cogl_blit_framebuffer() to cogl_framebuffer_blit().
const blitFramebuffer = Cogl.Framebuffer.prototype.blit
    ? (source, ...args) => source.blit(...args)
    : Cogl.blit_framebuffer;

const DOWNSAMPLE_DECLARATIONS = /* glsl */`
uniform float u_texel_x;
uniform float u_texel_y;
uniform float u_offset;
`;

const DOWNSAMPLE_CODE = /* glsl */`
vec2 uv = cogl_tex_coord_in[0].xy;
vec2 halfpixel = vec2(u_texel_x, u_texel_y) * u_offset;
vec4 sum = texture2D(cogl_sampler0, uv) * 4.0;
sum += texture2D(cogl_sampler0, uv - halfpixel);
sum += texture2D(cogl_sampler0, uv + halfpixel);
sum += texture2D(cogl_sampler0, uv + vec2(halfpixel.x, -halfpixel.y));
sum += texture2D(cogl_sampler0, uv + vec2(-halfpixel.x, halfpixel.y));
cogl_color_out = sum / 8.0;
`;

const UPSAMPLE_DECLARATIONS = /* glsl */`
uniform float u_texel_x;
uniform float u_texel_y;
uniform float u_offset;
`;

const UPSAMPLE_SAMPLES = /* glsl */`
vec2 uv = cogl_tex_coord_in[0].xy;
vec2 halfpixel = vec2(u_texel_x, u_texel_y) * u_offset;
vec4 sum = texture2D(cogl_sampler0, uv + vec2(-halfpixel.x * 2.0, 0.0));
sum += texture2D(cogl_sampler0, uv + vec2(-halfpixel.x, halfpixel.y)) * 2.0;
sum += texture2D(cogl_sampler0, uv + vec2(0.0, halfpixel.y * 2.0));
sum += texture2D(cogl_sampler0, uv + vec2(halfpixel.x, halfpixel.y)) * 2.0;
sum += texture2D(cogl_sampler0, uv + vec2(halfpixel.x * 2.0, 0.0));
sum += texture2D(cogl_sampler0, uv + vec2(halfpixel.x, -halfpixel.y)) * 2.0;
sum += texture2D(cogl_sampler0, uv + vec2(0.0, -halfpixel.y * 2.0));
sum += texture2D(cogl_sampler0, uv + vec2(-halfpixel.x, -halfpixel.y)) * 2.0;
`;

const OUTPUT_DECLARATIONS = /* glsl */`
uniform float u_width;
uniform float u_height;
uniform float u_corner_radius;
uniform float u_aa;
uniform float u_brightness;
uniform float u_opacity;
`;

const OUTPUT_MASK = /* glsl */`
color.rgb *= u_brightness;

vec2 size = vec2(max(1.0, u_width), max(1.0, u_height));
vec2 halfSize = size * 0.5;
vec2 p = uv * size;
float r = clamp(u_corner_radius, 0.0, min(halfSize.x, halfSize.y));
vec2 q = abs(p - halfSize) - halfSize + vec2(r);
float dist = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - r;
float aa = max(0.001, u_aa);
float alpha = 1.0 - smoothstep(-aa, aa, dist);
float mask = alpha * u_opacity;
cogl_color_out = vec4(color.rgb * mask, color.a * mask);
`;

let downsampleSnippet = null;
let upsampleSnippet = null;
let outputSnippet = null;
let blurredOutputSnippet = null;

function createSnippet(declarations, code) {
    const snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, declarations, null);
    snippet.set_replace(code);
    return snippet;
}

function getDownsampleSnippet() {
    if (!downsampleSnippet)
        downsampleSnippet = createSnippet(DOWNSAMPLE_DECLARATIONS, DOWNSAMPLE_CODE);
    return downsampleSnippet;
}

function getUpsampleSnippet() {
    if (!upsampleSnippet)
        upsampleSnippet = createSnippet(UPSAMPLE_DECLARATIONS, UPSAMPLE_SAMPLES + 'cogl_color_out = sum / 12.0;');
    return upsampleSnippet;
}

function getOutputSnippet(blurred) {
    if (blurred) {
        // Combine the last upsample and the mask to avoid a full-size intermediate texture.
        blurredOutputSnippet ??= createSnippet(UPSAMPLE_DECLARATIONS + OUTPUT_DECLARATIONS,
            UPSAMPLE_SAMPLES + 'vec4 color = sum / 12.0;' + OUTPUT_MASK);
        return blurredOutputSnippet;
    }
    if (!outputSnippet)
        outputSnippet = createSnippet(OUTPUT_DECLARATIONS,
            'vec2 uv = cogl_tex_coord_in[0].xy; vec4 color = texture2D(cogl_sampler0, uv);' + OUTPUT_MASK);
    return outputSnippet;
}

function createPassPipeline(coglContext, texture, snippet) {
    const pipeline = Cogl.Pipeline.new(coglContext);
    pipeline.set_layer_texture(0, texture);
    pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
    pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
    pipeline.add_snippet(snippet);
    return pipeline;
}

function createTarget(coglContext, width, height) {
    const texture = Cogl.Texture2D.new_with_size(coglContext, width, height);
    texture.set_components(Cogl.TextureComponents.RGBA);
    texture.allocate();
    const framebuffer = Cogl.Offscreen.new_with_texture(texture);
    framebuffer.allocate();
    framebuffer.set_viewport(0, 0, width, height);
    framebuffer.set_modelview_matrix(new Graphene.Matrix().init_identity());
    framebuffer.orthographic(0, 0, width, height, -1, 1);
    return {texture, framebuffer, width, height};
}

function createBlurPass(coglContext, src, dst, snippet) {
    const pipeline = createPassPipeline(coglContext, src.texture, snippet);
    pipeline.set_uniform_1f(pipeline.get_uniform_location('u_texel_x'), 1.0 / src.width);
    pipeline.set_uniform_1f(pipeline.get_uniform_location('u_texel_y'), 1.0 / src.height);
    const offsetLoc = pipeline.get_uniform_location('u_offset');
    return {dst, pipeline, offsetLoc};
}

// Single-effect background blur and rounded-corner clip. Blits the live stage
// framebuffer, runs Dual Kawase passes synchronously into cached offscreen
// targets, and draws the rounded masked result via a Clutter.PipelineNode.
export const SpotlightRoundedBlurEffect = GObject.registerClass(
    {GTypeName: 'SpotlightRoundedBlurEffect'},
    class SpotlightRoundedBlurEffect extends Clutter.Effect {
        _init(params = {}) {
            const {radius = 36, cornerRadius = 18, brightness = 0.95, ...rest} = params;
            super._init(rest);
            this._radius = Math.max(0, radius);
            this._cornerRadius = Math.max(0, cornerRadius);
            this._brightness = Math.max(0, Math.min(1, brightness));

            this._coglContext = null;
            this._captureTarget = null;
            this._levels = [];
            this._downPasses = [];
            this._upPasses = [];
            this._outputPipeline = null;
            this._outUniforms = null;
            this._targetWidth = 0;
            this._targetHeight = 0;
            this._targetIterations = -1;
        }

        get radius() {
            return this._radius;
        }

        set radius(value) {
            const clamped = Math.max(0, value);
            if (this._radius === clamped)
                return;
            this._radius = clamped;
            this.queue_repaint();
        }

        get cornerRadius() {
            return this._cornerRadius;
        }

        set cornerRadius(value) {
            const clamped = Math.max(0, value);
            if (this._cornerRadius === clamped)
                return;
            this._cornerRadius = clamped;
            this.queue_repaint();
        }

        get brightness() {
            return this._brightness;
        }

        set brightness(value) {
            const clamped = Math.max(0, Math.min(1, value));
            if (this._brightness === clamped)
                return;
            this._brightness = clamped;
            this.queue_repaint();
        }

        _ensureTargets(coglContext, width, height, iterations) {
            if (
                this._coglContext === coglContext &&
                this._captureTarget &&
                this._targetWidth === width &&
                this._targetHeight === height &&
                this._targetIterations === iterations
            )
                return;

            this._coglContext = coglContext;
            this._captureTarget = createTarget(coglContext, width, height);
            this._levels = [];
            let levelW = width;
            let levelH = height;
            for (let i = 0; i < iterations; i++) {
                levelW = Math.max(1, Math.floor(levelW / 2));
                levelH = Math.max(1, Math.floor(levelH / 2));
                this._levels.push(createTarget(coglContext, levelW, levelH));
            }

            // Each pass gets its own pipeline because PaintNodes execute after
            // vfunc_paint_node() returns.
            this._downPasses = [];
            this._upPasses = [];
            if (iterations > 0) {
                const downSnippet = getDownsampleSnippet();
                const upSnippet = getUpsampleSnippet();

                let src = this._captureTarget;
                for (let i = 0; i < iterations; i++) {
                    const dst = this._levels[i];
                    this._downPasses.push(createBlurPass(coglContext, src, dst, downSnippet));
                    src = dst;
                }

                // Cogl queues the reads. Writing back into a downsample target
                // would make the two framebuffers depend on each other.
                for (let i = iterations - 1; i > 0; i--) {
                    const size = this._levels[i - 1];
                    const dst = createTarget(coglContext, size.width, size.height);
                    this._upPasses.push(createBlurPass(coglContext, src, dst, upSnippet));
                    src = dst;
                }
            }

            const input = this._upPasses.at(-1)?.dst ?? this._levels.at(-1) ?? this._captureTarget;
            this._outputPipeline = createPassPipeline(coglContext, input.texture, getOutputSnippet(iterations > 0));
            if (iterations > 0) {
                this._outputPipeline.set_uniform_1f(this._outputPipeline.get_uniform_location('u_texel_x'), 1 / input.width);
                this._outputPipeline.set_uniform_1f(this._outputPipeline.get_uniform_location('u_texel_y'), 1 / input.height);
            }
            this._outUniforms = {
                offset: iterations > 0 ? this._outputPipeline.get_uniform_location('u_offset') : -1,
                width: this._outputPipeline.get_uniform_location('u_width'),
                height: this._outputPipeline.get_uniform_location('u_height'),
                cornerRadius: this._outputPipeline.get_uniform_location('u_corner_radius'),
                aa: this._outputPipeline.get_uniform_location('u_aa'),
                brightness: this._outputPipeline.get_uniform_location('u_brightness'),
                opacity: this._outputPipeline.get_uniform_location('u_opacity'),
            };

            this._targetWidth = width;
            this._targetHeight = height;
            this._targetIterations = iterations;
        }

        clearResources() {
            this._captureTarget = null;
            this._levels = [];
            this._downPasses = [];
            this._upPasses = [];
            this._outputPipeline = null;
            this._outUniforms = null;
            this._coglContext = null;
            this._targetWidth = 0;
            this._targetHeight = 0;
            this._targetIterations = -1;
        }

        vfunc_paint_node(node, paintContext, _flags) {
            if (!this.enabled)
                return;

            const actor = this.get_actor();
            if (!actor)
                return;
            const [actorW, actorH] = actor.get_size();
            if (actorW <= 0 || actorH <= 0)
                return;

            const stageFb = paintContext.get_framebuffer();
            if (!stageFb)
                return;

            const views = actor.peek_stage_views();
            const view = views.find(v => v.get_framebuffer() === stageFb) ?? views[0] ?? null;
            if (!view)
                return;

            const sourceFb = view.get_framebuffer() ?? stageFb;
            const layout = view.layout;
            const scale = view.get_scale() || 1;
            const extents = actor.get_transformed_extents();
            const x1 = Math.max(0, Math.floor((extents.origin.x - layout.x) * scale));
            const y1 = Math.max(0, Math.floor((extents.origin.y - layout.y) * scale));
            const x2 = Math.min(
                sourceFb.get_width(),
                Math.ceil((extents.origin.x + extents.size.width - layout.x) * scale),
            );
            const y2 = Math.min(
                sourceFb.get_height(),
                Math.ceil((extents.origin.y + extents.size.height - layout.y) * scale),
            );
            const copyW = x2 - x1;
            const copyH = y2 - y1;
            if (copyW <= 0 || copyH <= 0)
                return;

            const effectiveRadius = this._radius * scale;
            let iterations = 0;
            let offset = 0;
            if (effectiveRadius > 0) {
                iterations = effectiveRadius <= 8 ? 2
                    : effectiveRadius <= 24 ? 3
                        : effectiveRadius <= 52 ? 4
                            : 5;
                offset = Math.min(3.0, Math.max(0.5, effectiveRadius / (Math.pow(2, iterations - 1) * 2.5)));
            }

            this._ensureTargets(sourceFb.get_context(), copyW, copyH, iterations);

            const capture = this._captureTarget;
            blitFramebuffer(sourceFb, capture.framebuffer, x1, y1, 0, 0, copyW, copyH);

            for (const pass of this._downPasses) {
                pass.pipeline.set_uniform_1f(pass.offsetLoc, offset);
                pass.dst.framebuffer.draw_textured_rectangle(
                    pass.pipeline,
                    0, 0, pass.dst.width, pass.dst.height,
                    0, 0, 1, 1,
                );
            }

            for (const pass of this._upPasses) {
                pass.pipeline.set_uniform_1f(pass.offsetLoc, offset);
                pass.dst.framebuffer.draw_textured_rectangle(
                    pass.pipeline,
                    0, 0, pass.dst.width, pass.dst.height,
                    0, 0, 1, 1,
                );
            }

            const u = this._outUniforms;
            if (u.offset >= 0)
                this._outputPipeline.set_uniform_1f(u.offset, offset);
            this._outputPipeline.set_uniform_1f(u.width, actorW);
            this._outputPipeline.set_uniform_1f(u.height, actorH);
            this._outputPipeline.set_uniform_1f(u.cornerRadius, this._cornerRadius);
            this._outputPipeline.set_uniform_1f(u.aa, 0.5 / Math.max(1.0, scale));
            this._outputPipeline.set_uniform_1f(u.brightness, this._brightness);
            this._outputPipeline.set_uniform_1f(u.opacity, actor.get_paint_opacity() / 255.0);

            const outputNode = new Clutter.PipelineNode(this._outputPipeline);
            outputNode.add_rectangle(new Clutter.ActorBox({
                x1: 0,
                y1: 0,
                x2: actorW,
                y2: actorH,
            }));
            node.add_child(outputNode);
        }
    },
);
