import { NextResponse, type NextRequest } from "next/server";
import { getBusinessContext } from "@/lib/auth/context";
import { getDocumentFile } from "@/lib/services/documents";

/** Serves a document only to users with access to its business (checked per request). */
export async function GET(_req: NextRequest, { params }: RouteContext<"/api/documents/[id]/file">) {
  const ctx = await getBusinessContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  try {
    const file = await getDocumentFile(ctx, id);
    if (!file) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return new NextResponse(new Uint8Array(file.data), {
      headers: {
        "Content-Type": file.doc.mime_type,
        "Content-Disposition": `inline; filename="${file.doc.file_name.replace(/"/g, "")}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        // Sandbox non-PDF content; the browser PDF viewer cannot run inside a sandbox.
        ...(file.doc.mime_type === "application/pdf" ? {} : { "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox" }),
        "X-Frame-Options": "SAMEORIGIN",
      },
    });
  } catch (err) {
    console.error("[document file]", err);
    return NextResponse.json({ error: "Could not read file" }, { status: 500 });
  }
}
