"use client";

import { useEffect, useState } from "react";
import { FileWarning } from "@/components/SeemplifyIcons";
import { BusyMark } from "@/components/BusyMark";

interface RenderedPage {
  dataUrl: string;
  pageNumber: number;
  width: number;
  height: number;
}

interface PdfDocumentPreviewProps {
  blob: Blob | null;
  title: string;
  emptyMessage?: string;
}

export function PdfDocumentPreview({ blob, title, emptyMessage = "No PDF preview is available yet." }: PdfDocumentPreviewProps) {
  const [pages, setPages] = useState<RenderedPage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!blob) {
      setPages([]);
      setError("");
      return;
    }

    let cancelled = false;
    let loadingTask: { destroy: () => Promise<void> } | null = null;
    setLoading(true);
    setError("");
    setPages([]);

    async function destroyLoadingTask() {
      const task = loadingTask;
      loadingTask = null;
      if (task) await task.destroy().catch(() => undefined);
    }

    async function renderPdf() {
      try {
        const pdfjsLib = await import("pdfjs-dist");
        pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.mjs", import.meta.url).toString();

        const data = await blob!.arrayBuffer();
        const task = pdfjsLib.getDocument({ data });
        loadingTask = task;
        const pdf = await task.promise;
        const renderedPages: RenderedPage[] = [];

        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
          if (cancelled) break;

          const page = await pdf.getPage(pageNumber);
          const viewport = page.getViewport({ scale: 1.35 });
          const canvas = window.document.createElement("canvas");

          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          await page.render({ canvas, viewport }).promise;

          renderedPages.push({
            dataUrl: canvas.toDataURL("image/png"),
            pageNumber,
            width: canvas.width,
            height: canvas.height,
          });
        }

        if (!cancelled) setPages(renderedPages);
      } finally {
        await destroyLoadingTask();
      }
    }

    renderPdf()
      .catch((renderError) => {
        if (!cancelled) setError(renderError.message || "Could not render PDF preview");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      void destroyLoadingTask();
    };
  }, [blob]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center gap-3 p-6 text-sm text-slate-600">
        <BusyMark className="h-5 w-5 text-blue-600" />
        Rendering PDF preview...
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="max-w-md rounded-md border border-amber-200 bg-amber-50 p-5 text-center text-sm text-amber-900">
          <FileWarning className="mx-auto mb-3 h-8 w-8" />
          <p className="font-semibold">The PDF preview could not be rendered.</p>
          <p className="mt-2 leading-6">{error}</p>
        </div>
      </div>
    );
  }

  if (pages.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-sm text-slate-600">
        {emptyMessage}
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto bg-slate-100 px-4 py-6">
      <div className="mx-auto flex max-w-[920px] flex-col gap-5">
        {pages.map((page) => (
          <figure key={page.pageNumber} className="rounded-sm bg-white shadow-sm ring-1 ring-slate-200">
            <img
              src={page.dataUrl}
              alt={`${title} page ${page.pageNumber}`}
              width={page.width}
              height={page.height}
              className="h-auto w-full"
              draggable={false}
            />
          </figure>
        ))}
      </div>
    </div>
  );
}
