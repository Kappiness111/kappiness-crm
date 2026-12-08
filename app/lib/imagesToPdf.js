/* Turns photos of a paper case sheet into one PDF in the browser, one image per page (A4, fitted, in the chosen
   order). No library: each image is drawn on a canvas (which also applies the photo's rotation), saved as JPEG and
   embedded in a small hand-written PDF. Large photos are scaled down so the PDF stays under the upload limit. */

const A4 = { w: 595.28, h: 841.89 }; // points
const MARGIN = 18;
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const MAX_IMAGES = 20;

export function isImageFile(file) {
  return Boolean(file) && (IMAGE_TYPES.includes(file.type) || /\.(jpe?g|png|webp)$/i.test(file.name || ""));
}

async function decode(file) {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      // fall back to an <img> below
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } catch {
    throw new Error(`"${file.name}" could not be read as an image. Use a JPG or PNG photo.`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// One image as JPEG bytes, longest side at most maxSide pixels, on a white background (for transparent PNGs).
async function toJpeg(source, maxSide, quality) {
  const sw = source.width;
  const sh = source.height;
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(source, 0, 0, w, h);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  if (!blob) throw new Error("Could not convert the photo. Please try another image.");
  return { bytes: new Uint8Array(await blob.arrayBuffer()), w, h };
}

function buildPdf(images) {
  const enc = new TextEncoder();
  const parts = [];
  const offsets = [];
  let length = 0;
  const push = (chunk) => {
    const bytes = typeof chunk === "string" ? enc.encode(chunk) : chunk;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (id, body) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
    body();
    push("\nendobj\n");
  };

  push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  // Objects: 1 catalog, 2 pages, then per image: page, contents, image.
  const pageIds = images.map((_, i) => 3 + i * 3);
  object(1, () => push("<< /Type /Catalog /Pages 2 0 R >>"));
  object(2, () => push(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${images.length} >>`));

  images.forEach((img, i) => {
    const pageId = pageIds[i];
    const page = img.w > img.h ? { w: A4.h, h: A4.w } : A4; // landscape photos get a landscape page
    const fit = Math.min((page.w - 2 * MARGIN) / img.w, (page.h - 2 * MARGIN) / img.h);
    const dw = img.w * fit;
    const dh = img.h * fit;
    const x = (page.w - dw) / 2;
    const y = (page.h - dh) / 2;
    const content = `q ${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm /Im0 Do Q`;

    object(pageId, () =>
      push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.w} ${page.h}] ` +
          `/Resources << /XObject << /Im0 ${pageId + 2} 0 R >> >> /Contents ${pageId + 1} 0 R >>`
      )
    );
    object(pageId + 1, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
    object(pageId + 2, () => {
      push(
        `<< /Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /DeviceRGB ` +
          `/BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>\nstream\n`
      );
      push(img.bytes);
      push("\nendstream");
    });
  });

  const count = 3 + images.length * 3;
  const xref = length;
  let table = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let id = 1; id < count; id += 1) table += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  push(table);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: "application/pdf" });
}

// Converts the photos, in order, into one PDF File no larger than maxBytes (tries smaller sizes if needed).
export async function imagesToPdf(files, { fileName = "case-sheet.pdf", maxBytes = 10 * 1024 * 1024 } = {}) {
  const sources = [];
  for (const file of files) sources.push(await decode(file));
  const attempts = [
    [2200, 0.85],
    [1800, 0.75],
    [1400, 0.65],
    [1100, 0.55],
  ];
  try {
    for (const [side, quality] of attempts) {
      const images = [];
      for (const source of sources) images.push(await toJpeg(source, side, quality));
      const blob = buildPdf(images);
      if (blob.size <= maxBytes) return new File([blob], fileName, { type: "application/pdf" });
    }
  } finally {
    sources.forEach((source) => source.close && source.close());
  }
  throw new Error("These photos make a PDF larger than 10 MB. Upload fewer photos at a time.");
}
