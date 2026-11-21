/**
 * Pictures a member shows or uses as a portrait, made small in the browser before upload
 * (People in the Channel, Requirements 1.5 and 3.4). Drawing on a canvas applies the photo's rotation and
 * leaves its location and camera details behind.
 */

/** The longest side of a picture shown in the Channel. */
export const PICTURE_SIDE = 1600;
/** The side of a portrait made from a photo. */
export const PORTRAIT_SIDE = 1024;
const QUALITY = 0.85;

export const UNREADABLE_PICTURE = "This picture can't be read here. Try a JPEG or a screenshot.";

/** A picture the browser could not read. */
export class UnreadablePicture extends Error {
  constructor() {
    super(UNREADABLE_PICTURE);
    this.name = "UnreadablePicture";
  }
}

/** A decoded picture: its size, and something a canvas can draw. */
export type Decoded = Readonly<{ width: number; height: number; source: CanvasImageSource; close?: () => void }>;

/** A canvas to draw on, and how to turn it into a JPEG. */
export type DrawSurface = Readonly<{
  draw: (source: CanvasImageSource, crop: Crop, width: number, height: number) => void;
  toJpeg: (quality: number) => Promise<Blob | null>;
}>;

export type PictureTools = Readonly<{
  decode: (file: Blob) => Promise<Decoded>;
  surface: (width: number, height: number) => DrawSurface;
}>;

/** The part of the picture to draw. */
export type Crop = Readonly<{ x: number; y: number; width: number; height: number }>;

/** The size that fits within `side` on its longer side, never larger than the picture. */
export function fitWithin(width: number, height: number, side: number): Readonly<{ width: number; height: number }> {
  const scale = Math.min(1, side / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The centred square of a picture. */
export function centreSquare(width: number, height: number): Crop {
  const side = Math.min(width, height);
  return { x: Math.round((width - side) / 2), y: Math.round((height - side) / 2), width: side, height: side };
}

const browserTools: PictureTools = {
  decode: async (file) => {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    return { width: bitmap.width, height: bitmap.height, source: bitmap, close: () => bitmap.close() };
  },
  surface: (width, height) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return {
      draw: (source, crop, w, h) => canvas.getContext("2d")?.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, w, h),
      toJpeg: (quality) => new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality)),
    };
  },
};

async function redraw(file: Blob, tools: PictureTools, shape: (decoded: Decoded) => Readonly<{ crop: Crop; width: number; height: number }>): Promise<Blob> {
  let decoded: Decoded;
  try {
    decoded = await tools.decode(file);
  } catch {
    throw new UnreadablePicture();
  }
  try {
    if (decoded.width < 1 || decoded.height < 1) throw new UnreadablePicture();
    const { crop, width, height } = shape(decoded);
    const surface = tools.surface(width, height);
    surface.draw(decoded.source, crop, width, height);
    const jpeg = await surface.toJpeg(QUALITY);
    if (jpeg === null) throw new UnreadablePicture();
    return jpeg;
  } finally {
    decoded.close?.();
  }
}

/** A JPEG of the picture whose longer side is at most 1600 pixels. */
export function shrinkPicture(file: Blob, tools: PictureTools = browserTools): Promise<Blob> {
  return redraw(file, tools, ({ width, height }) => ({ crop: { x: 0, y: 0, width, height }, ...fitWithin(width, height, PICTURE_SIDE) }));
}

/** A square JPEG portrait from the centre of a photo, at most 1024 pixels a side. */
export function squarePicture(file: Blob, tools: PictureTools = browserTools): Promise<Blob> {
  return redraw(file, tools, ({ width, height }) => {
    const crop = centreSquare(width, height);
    const side = Math.min(crop.width, PORTRAIT_SIDE);
    return { crop, width: side, height: side };
  });
}
