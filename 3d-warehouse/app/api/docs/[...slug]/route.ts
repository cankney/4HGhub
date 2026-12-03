import { NextRequest, NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';

const ALLOWED_CATEGORIES = new Set(['benefits', 'forklift']);
const SAFE_FILENAME_RE = /^[a-zA-Z0-9._-]+\.pdf$/;

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string[] }> }
) {
  try {
    const { slug } = await context.params;
    if (!Array.isArray(slug) || slug.length !== 2) {
      return NextResponse.json({ error: 'Invalid document path.' }, { status: 400 });
    }

    const [category, filename] = slug;
    if (!ALLOWED_CATEGORIES.has(category) || !SAFE_FILENAME_RE.test(filename)) {
      return NextResponse.json({ error: 'Forbidden document path.' }, { status: 403 });
    }

    const baseDir = path.resolve(process.cwd(), 'private-docs', category);
    const filePath = path.resolve(baseDir, filename);

    if (!filePath.startsWith(baseDir + path.sep) || !fs.existsSync(filePath)) {
      return NextResponse.json({ error: 'Document not found.' }, { status: 404 });
    }

    const fileBuffer = fs.readFileSync(filePath);
    const isDownload = req.nextUrl.searchParams.get('download') === '1';
    const disposition = isDownload
      ? `attachment; filename="${filename}"`
      : `inline; filename="${filename}"`;

    return new NextResponse(new Uint8Array(fileBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': disposition,
        'Content-Length': String(fileBuffer.length),
        'Cache-Control': 'private, no-store, max-age=0',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return NextResponse.json({ error: 'Failed to load document.' }, { status: 500 });
  }
}
