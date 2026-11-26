import { ApiError, getPreview } from "@/lib/api";
import type { PreviewResponse } from "@/lib/types";
import { ClientPreviewView } from "@/components/ClientPreviewView";

export const dynamic = "force-dynamic";

interface ClientPreviewPageProps {
  params: Promise<{ slug: string }>;
}

export default async function ClientPreviewPage({
  params,
}: ClientPreviewPageProps) {
  const { slug: rawSlug } = await params;
  let decodedSlug = rawSlug || "";
  try {
    decodedSlug = decodeURIComponent(rawSlug || "");
  } catch {
    decodedSlug = rawSlug || "";
  }

  let initialData: PreviewResponse | null = null;
  let initialNotFound = !decodedSlug;
  let initialError: string | null = null;

  if (decodedSlug) {
    try {
      initialData = await getPreview(decodedSlug);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        initialNotFound = true;
      } else {
        initialError =
          err instanceof Error
            ? err.message
            : "Failed to load client preview.";
      }
    }
  }

  return (
    <ClientPreviewView
      key={decodedSlug}
      initialSlug={decodedSlug}
      initialData={initialData}
      initialNotFound={initialNotFound}
      initialError={initialError}
    />
  );
}
