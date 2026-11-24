/**
 * Gallery: only frames the approver rated 5/5 without a detail complaint (M1b blind study and M1c, 2026-11-24,
 * out/memory/m1b|m1c/ratings.json) plus The Thaw. Captions name the look each frame was made with.
 */
export interface GalleryItem { src: string; look: string }
export interface GalleryTab { id: "ads" | "brand" | "film"; label: string; aspect: "tall" | "wide"; items: GalleryItem[] }

export const GALLERY: GalleryTab[] = [
  {
    id: "ads",
    label: "Social ads",
    aspect: "tall",
    items: [
      { src: "/launch/ad-7.jpg", look: "Phone selfie in the kitchen" },
      { src: "/launch/ad-3.jpg", look: "City street, sunny morning" },
      { src: "/launch/ad-6.jpg", look: "Candid, mid-laugh" },
      { src: "/launch/ad-2.jpg", look: "Can as the hero, her behind it" },
      { src: "/launch/ad-1.jpg", look: "Cinematic, shallow focus" },
      { src: "/launch/ad-5.jpg", look: "Warm grade, creamy skin" },
      { src: "/launch/ad-4.jpg", look: "Plain grey studio" },
      { src: "/launch/ad-8.jpg", look: "Extra skin and hair detail" },
    ],
  },
  {
    id: "brand",
    label: "Brand films",
    aspect: "wide",
    items: [
      { src: "/launch/brand-1.jpg", look: "Lakeside dawn, full face detail" },
      { src: "/launch/brand-2.jpg", look: "Teal and orange grade" },
      { src: "/launch/brand-3.jpg", look: "Soft overcast daylight" },
    ],
  },
  {
    id: "film",
    label: "Short films",
    aspect: "wide",
    items: [
      { src: "/thaw/kf-1.jpg", look: "The Thaw: the boat at dawn" },
      { src: "/launch/film-2.jpg", look: "Night rain at the bus shelter" },
      { src: "/launch/film-4.jpg", look: "85 mm close-up, street-light bokeh" },
      { src: "/thaw/kf-2.jpg", look: "The Thaw: the birch clearing" },
      { src: "/launch/film-1.jpg", look: "Clean digital, no grain" },
      { src: "/launch/film-3.jpg", look: "Flat, even night light" },
    ],
  },
];
