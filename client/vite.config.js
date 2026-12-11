import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readdir, readFile } from 'node:fs/promises';

const pdfPreviewAssets = {
    name: 'pdf-preview-assets',
    apply: 'build',
    async generateBundle() {
        const source = new URL('./node_modules/pdfjs-dist/', import.meta.url);
        const files = ['LICENSE'];
        for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
            const names = await readdir(new URL(folder + '/', source));
            files.push(...names
                .filter(filename => folder !== 'wasm' || filename.includes('_nowasm_fallback') || filename.startsWith('LICENSE'))
                .map(filename => folder + '/' + filename));
        }
        for (const filename of files) {
            this.emitFile({ type: 'asset', fileName: 'assets/pdf/' + filename, source: await readFile(new URL(filename, source)) });
        }
    }
};

const apiProxy = {
    target: 'http://localhost:8000',
    changeOrigin: true,
    bypass: (request) => {
        const acceptHeader = String(request.headers.accept || '').toLowerCase();
        const isBrowserNavigation = request.method === 'GET'
            && acceptHeader.includes('text/html')
            && !acceptHeader.includes('application/json');

        return isBrowserNavigation ? '/index.html' : undefined;
    }
};

export default defineConfig({
    plugins: [react(), pdfPreviewAssets],
    envPrefix: ['VITE_', 'REACT_APP_'],
    build: {
        outDir: 'build',
        emptyOutDir: true
    },
    server: {
        port: 3000,
        proxy: {
            '^/(auth|emails|email|send|save|save-draft|starred|read|delete|bin|spam|archive|move-to-label|sync|settings|labels|contacts)': apiProxy
        }
    }
});
