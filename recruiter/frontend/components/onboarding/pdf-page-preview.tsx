"use client";

import { useEffect, useState } from "react";
import { FileWarning } from "@/components/SeemplifyIcons";
import { BusyMark } from "@/components/BusyMark";

interface RenderedPage {
  dataUrl: string;
  pageNumber: number;
  totalPages: number;
  width: number;
  height: number;
}

interface PdfPagePreviewProps {
  blob: Blob | null;
  pageNumber: number;
  title: string;
  onPageCount?: (count: number) => void;
  onPageRendered?: (page: Pick<RenderedPage, "pageNumber" | "totalPages" | "width" | "height">) => void;
}

export function PdfPagePreview({ blob, pageNumber, title, onPageCount, onPageRendered }: PdfPagePreviewProps) {
  const [renderedPage, setRenderedPage] = useState<RenderedPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!blob) {
      setRenderedPage(null);
      setError("");
      onPageCount?.(1);
      return;
    }

    let cancelled = false;
    let loadingTask: { destroy: () => Promise<void> } | null = null;
    setLoading(true);
    setError("");
    setRenderedPage(null);

    async function destroyLoadingTask() {
      const task = loadingTask;
      loadingTask = null;
      if (task) await task.destroy().catch(() => undefined);
    }

    async function renderPage() {
      try {
        const pdfjsLib = await import("pdfjs-dist");
        pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.mjs", import.meta.url).toString();

        const data = await blob!.arrayBuffer();
        const task = pdfjsLib.getDocument({ data });
        loadingTask = task;
        const pdf = await task.promise;
        const totalPages = pdf.numPages || 1;
        const safePageNumber = Math.max(1, Math.min(pageNumber, totalPages));
        const page = await pdf.getPage(safePageNumber);
        const viewport = page.getViewport({ scale: 1.5 });
        const canvas = window.document.createElement("canvas");

        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport }).promise;

        if (!cancelled) {
          const pageInfo = {
            pageNumber: safePageNumber,
            totalPages,
            width: canvas.width,
            height: canvas.height,
          };
          onPageCount?.(totalPages);
          onPageRendered?.(pageInfo);
          setRenderedPage({
            dataUrl: canvas.toDataURL("image/png"),
            ...pageInfo,
          });
        }
      } finally {
        await destroyLoadingTask();
      }
    }

    renderPage()
      .catch((renderError) => {
        if (!cancelled) {
          setError(renderError.message || "Could not render PDF preview");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      void destroyLoadingTask();
    };
  }, [blob, onPageCount, onPageRendered, pageNumber]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center gap-3 text-sm text-slate-500">
        <BusyMark className="h-5 w-5 text-blue-600" />
        Rendering document preview...
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="max-w-sm rounded-md border border-amber-200 bg-amber-50 p-4 text-center text-sm text-amber-900">
          <FileWarning className="mx-auto mb-3 h-7 w-7" />
          <p className="font-semibold">The PDF preview could not be rendered.</p>
          <p className="mt-2 text-xs leading-5">{error}</p>
        </div>
      </div>
    );
  }

  if (!renderedPage) {
    return <div className="flex h-full items-center justify-center text-sm text-slate-500">No PDF preview is available yet.</div>;
  }

  return (
    <img
      src={renderedPage.dataUrl}
      alt={`${title} page ${renderedPage.pageNumber}`}
      width={renderedPage.width}
      height={renderedPage.height}
      className="block h-full w-full object-fill"
      draggable={false}
    />
  );
}
