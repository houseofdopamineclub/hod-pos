import { gbpRequest } from "./google-business";
import { normalizePage, type GalleryCategory, type GalleryFilter, type GalleryPage } from "./gbp-gallery-model";

export async function fetchGallery(category: GalleryCategory, filter: GalleryFilter, cursor?: string): Promise<GalleryPage> {
  const raw = await gbpRequest<unknown>("gallery", cursor ? { category, filter, cursor } : { category, filter });
  return normalizePage(raw);
}
