/** Preparing a receipt photo on the phone: cut to the item lines, shrink, and drop all metadata (SPEC 3.2, 6). */
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { discardPhotos } from "./discard";

/** Largest side the model reads at full detail; more only adds upload time. */
const MAX_SIDE = 2576;

export interface Photo {
  uri: string;
  width: number;
  height: number;
}

/** Re-save the photo upright, so the size we measure matches what is shown. */
export async function normalizePhoto(uri: string): Promise<Photo> {
  const image = await ImageManipulator.manipulate(uri).renderAsync();
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.9 });
  discardPhotos([uri]);
  return { uri: saved.uri, width: saved.width, height: saved.height };
}

/** The part between `top` and `bottom` (fractions of the height) as base64 JPEG. */
export async function cropToLines(photo: Photo, top: number, bottom: number): Promise<string> {
  const originY = Math.round(photo.height * top);
  const height = Math.max(1, Math.min(photo.height - originY, Math.round(photo.height * (bottom - top))));
  const context = ImageManipulator.manipulate(photo.uri).crop({ originX: 0, originY, width: photo.width, height });
  if (Math.max(photo.width, height) > MAX_SIDE) context.resize(height >= photo.width ? { width: null, height: MAX_SIDE } : { width: MAX_SIDE, height: null });
  const saved = await (await context.renderAsync()).saveAsync({ format: SaveFormat.JPEG, compress: 0.8, base64: true });
  discardPhotos([saved.uri]);
  if (!saved.base64) throw new Error("The photo couldn't be prepared.");
  return saved.base64.replace(/^data:[^,]*,/, "");
}
