const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');
const sass = require('sass');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

const AV2_DIR = path.dirname(require.resolve('alignment-viewer-2/package.json'));
const WEBVIEW_OUT = path.join(__dirname, 'dist', 'webview');

/**
 * @type {import('esbuild').Plugin}
 */
const esbuildProblemMatcherPlugin = {
	name: 'esbuild-problem-matcher',

	setup(build) {
		build.onStart(() => {
			console.log('[watch] build started');
		});
		build.onEnd((result) => {
			result.errors.forEach(({ text, location }) => {
				console.error(`✘ [ERROR] ${text}`);
				if (location) {
					console.error(`    ${location.file}:${location.line}:${location.column}:`);
				}
			});
			console.log('[watch] build finished');
		});
	},
};

/**
 * AlignmentViewer 2.0 imports .scss files the way webpack's css-loader
 * expects (CSS modules with ICSS `:export` blocks that pass color schemes
 * to JavaScript). Its CSS is already shipped precompiled in
 * dist/standalone/alignmentviewer.css, which the webview loads, so here each
 * .scss import becomes a JS module that only default-exports its `:export`
 * values (or an empty object).
 *
 * @type {import('esbuild').Plugin}
 */
const av2ScssExportsPlugin = {
	name: 'av2-scss-exports',
	setup(build) {
		build.onLoad({ filter: /\.scss$/ }, (args) => {
			const { css } = sass.compile(args.path, { logger: sass.Logger.silent });
			const exportsObj = {};
			for (const block of css.matchAll(/:export\s*\{([^}]*)\}/g)) {
				for (const decl of block[1].split(';')) {
					const i = decl.indexOf(':');
					if (i < 0) {
						continue;
					}
					const key = decl.slice(0, i).trim();
					const value = decl.slice(i + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
					if (key) {
						// AV2 splits these comma-separated color lists on ","; Sass versions
						// newer than the one AV2 pins (1.69.7) can emit rgb(a, b, c), which breaks that.
						if (/Sty(Colors|BackgroundColors\w*|LetterColors\w*)_/.test(key) && value.includes('(')) {
							throw new Error(`${path.basename(args.path)}: ${key} contains functional colors; use sass 1.69.7`);
						}
						exportsObj[key] = value;
					}
				}
			}
			return { contents: `export default ${JSON.stringify(exportsObj)};`, loader: 'js' };
		});
	},
};

/** Copy static webview assets (AV2's compiled CSS and the icons it references). */
function copyWebviewAssets() {
	fs.mkdirSync(path.join(WEBVIEW_OUT, 'media'), { recursive: true });
	fs.copyFileSync(
		path.join(AV2_DIR, 'dist', 'standalone', 'alignmentviewer.css'),
		path.join(WEBVIEW_OUT, 'alignmentviewer.css')
	);
	for (const f of fs.readdirSync(path.join(__dirname, 'media'))) {
		fs.copyFileSync(path.join(__dirname, 'media', f), path.join(WEBVIEW_OUT, 'media', f));
	}
}

async function main() {
	const extensionCtx = await esbuild.context({
		entryPoints: ['src/extension.ts'],
		bundle: true,
		format: 'cjs',
		minify: production,
		sourcemap: !production,
		sourcesContent: false,
		platform: 'node',
		outfile: 'dist/extension.js',
		external: ['vscode'],
		logLevel: 'silent',
		plugins: [esbuildProblemMatcherPlugin],
	});

	const webviewCtx = await esbuild.context({
		entryPoints: { main: 'webview/main.tsx' },
		bundle: true,
		format: 'iife',
		platform: 'browser',
		target: 'es2022',
		minify: production,
		// production: collect bundled packages' license comments in main.js.LEGAL.txt
		legalComments: production ? 'linked' : 'eof',
		// NB: never enable keepNames here. AlignmentViewer builds web workers from
		// Function.toString(), and esbuild's __name() helper would not exist in the worker.
		sourcemap: !production,
		sourcesContent: false,
		outdir: WEBVIEW_OUT,
		// use the ES module build of the library (its "module" field points at CommonJS)
		alias: { 'alignment-viewer-2': path.join(AV2_DIR, 'dist', 'esm', 'index.js') },
		define: {
			'process.env.NODE_ENV': JSON.stringify(production ? 'production' : 'development'),
			// icon base URL; set by the webview HTML to the extension's media folder
			'process.env.PUBLIC_URL': 'window.__AV2_PUBLIC_URL__',
		},
		loader: { '.css': 'css' },
		logLevel: 'silent',
		plugins: [av2ScssExportsPlugin, esbuildProblemMatcherPlugin],
	});

	copyWebviewAssets();

	if (watch) {
		await Promise.all([extensionCtx.watch(), webviewCtx.watch()]);
	} else {
		await Promise.all([extensionCtx.rebuild(), webviewCtx.rebuild()]);
		await Promise.all([extensionCtx.dispose(), webviewCtx.dispose()]);
	}
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
