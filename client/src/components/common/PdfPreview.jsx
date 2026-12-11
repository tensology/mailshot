import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { EventBus, LinkTarget, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';

GlobalWorkerOptions.workerSrc = workerUrl;

const control = 'grid h-9 w-9 shrink-0 place-items-center rounded-md hover:bg-slate-100 focus-visible:outline focus-visible:outline-blue-500 disabled:opacity-40 dark:hover:bg-slate-700';
const assets = import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : '/assets/pdf/';

const PdfPreview = ({ blob, onError }) => {
    const containerRef = useRef(null);
    const viewerRef = useRef(null);
    const onErrorRef = useRef(onError);
    onErrorRef.current = onError;
    const [page, setPage] = useState(1);
    const [pageCount, setPageCount] = useState(0);

    useEffect(() => {
        const abort = new AbortController();
        const events = new EventBus();
        const links = new PDFLinkService({ eventBus: events, externalLinkTarget: LinkTarget.BLANK });
        const viewer = new PDFViewer({
            container: containerRef.current, eventBus: events, linkService: links,
            abortSignal: abort.signal, maxCanvasPixels: 16777216
        });
        viewerRef.current = viewer;
        links.setViewer(viewer);
        events.on('pagesinit', () => {
            viewer.currentScaleValue = 'page-width';
        }, { signal: abort.signal });
        events.on('pagechanging', ({ pageNumber }) => setPage(pageNumber), { signal: abort.signal });
        events.on('pagerendered', ({ error }) => {
            if (error) onErrorRef.current();
        }, { signal: abort.signal });

        let task;
        const load = async () => {
            const bytes = await blob.arrayBuffer();
            if (abort.signal.aborted) return;
            task = getDocument({
                data: new Uint8Array(bytes), cMapUrl: assets + 'cmaps/',
                standardFontDataUrl: assets + 'standard_fonts/', wasmUrl: assets + 'wasm/', useWasm: false,
                isEvalSupported: false, enableXfa: false
            });
            const document = await task.promise;
            if (abort.signal.aborted) return;
            viewer.setDocument(document);
            links.setDocument(document);
            setPageCount(document.numPages);
        };
        load().catch(() => {
            if (!abort.signal.aborted) onErrorRef.current();
        });
        return () => {
            viewerRef.current = null;
            viewer.setDocument(null);
            links.setDocument(null);
            abort.abort();
            void task?.destroy().catch(() => {});
        };
    }, [blob]);

    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="flex shrink-0 items-center justify-center gap-2 border-b border-slate-200 bg-white px-2 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-white">
                <button type="button" aria-label="Previous PDF page" className={control} disabled={page <= 1} onClick={() => viewerRef.current?.previousPage()}><ChevronLeft size={18} /></button>
                <span role="status" className="min-w-12 text-center tabular-nums">{pageCount ? `${page} / ${pageCount}` : 'Loading PDF…'}</span>
                <button type="button" aria-label="Next PDF page" className={control} disabled={!pageCount || page >= pageCount} onClick={() => viewerRef.current?.nextPage()}><ChevronRight size={18} /></button>
                <button type="button" aria-label="Zoom out of PDF" className={control} disabled={!pageCount} onClick={() => viewerRef.current?.decreaseScale()}><Minus size={18} /></button>
                <button type="button" aria-label="Zoom in on PDF" className={control} disabled={!pageCount} onClick={() => viewerRef.current?.increaseScale()}><Plus size={18} /></button>
            </div>
            <div className="relative min-h-0 flex-1">
                <div ref={containerRef} tabIndex={0} aria-label="PDF pages" className="absolute inset-0 overflow-auto focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-blue-500">
                    <div className="pdfViewer" />
                </div>
            </div>
        </div>
    );
};

export default PdfPreview;
