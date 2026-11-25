/**
 * The Tokyo place pack (docs/WORKFLOWS_PLAN.md §4d): the first hand-written gold pack. Data, not code. No real building
 * names, no brands, no real people: "Shibuya-style" describes a layout, never a landmark by name in the prompt text.
 */
import type { PlacePack } from "./types";

export const TOKYO: PlacePack = {
  id: "tokyo",
  name: "Tokyo",
  keywords: ["tokyo", "shibuya", "shinjuku", "akihabara", "japan", "japanese city", "kabukicho", "ginza", "harajuku"],
  medium: "photo",
  placeTypes: [
    {
      id: "scramble_crossing", name: "Scramble crossing at night", keywords: ["crossing", "scramble", "intersection", "shibuya", "busy street", "crowds"],
      fingerprint: "a huge Tokyo scramble crossing at night: white zebra stripes in every direction including the diagonals, giant glowing video screens on the facades of three or four tall buildings, layered vertical signs in Japanese, two hundred or more people crossing in all directions, boxy taxis waiting at the red light, overhead traffic signals",
      light: "night: neon and LED screens, white convenience-store light, wet asphalt reflecting the colours",
      revealShot: "a wide from eye level at the kerb, 24 mm, the crowd filling the crossing and the screens above",
    },
    {
      id: "izakaya_alley", name: "Narrow izakaya alley", keywords: ["alley", "izakaya", "yokocho", "lanterns", "bar street", "food alley"],
      fingerprint: "a narrow Tokyo drinking alley one to two metres wide: red paper lanterns, smoke from yakitori grills, tiny bars with noren curtains and handwritten Japanese menus, wooden stools, overhead tangles of cables",
      light: "night: warm lantern light and bare bulbs, smoke catching the light",
      revealShot: "a wide down the length of the alley at eye level, 28 mm",
    },
    {
      id: "shotengai", name: "Covered shopping street", keywords: ["shopping street", "arcade", "shotengai", "market", "shops"],
      fingerprint: "a covered Tokyo shopping street (shotengai): a translucent arcade roof, hanging banners and seasonal decorations, small shop fronts with goods spilling out, bicycles parked along the side, shoppers and older locals",
      light: "daylight through the arcade roof mixed with shop lights",
      revealShot: "a wide along the street at eye level, 28 mm",
    },
    {
      id: "neon_side_street", name: "Neon district side street", keywords: ["neon", "nightlife", "kabukicho", "district", "side street", "lights"],
      fingerprint: "a Tokyo nightlife side street: tall vertical stacks of illuminated signs in Japanese on every building, karaoke and restaurant floors stacked up the facades, taxis crawling through, groups of friends and office workers walking",
      light: "night: saturated neon, pink, blue and white sign light",
      revealShot: "a low-angle wide looking up the sign stacks, 24 mm",
    },
    {
      id: "residential_backstreet", name: "Residential backstreet", keywords: ["backstreet", "residential", "quiet street", "neighbourhood", "neighborhood", "vending machine"],
      fingerprint: "a quiet Tokyo residential backstreet: overhead power lines on concrete poles, glowing drink vending machines, small kei cars, potted plants on doorsteps, bicycles, a convex traffic mirror on a pole",
      light: "dusk or night: vending-machine glow and a few street lamps",
      revealShot: "a wide down the street at eye level, 35 mm",
    },
    {
      id: "station_exit", name: "Station exit at rush hour", keywords: ["station", "train", "commuters", "rush hour", "metro", "subway"],
      fingerprint: "a Tokyo station exit at rush hour: rows of ticket gates, commuters in dark suits walking fast in two streams, wet umbrellas, platform and exit signs in Japanese and English, tiled floors",
      light: "cool fluorescent station light, evening blue outside",
      revealShot: "a wide from the gates looking out, 28 mm",
    },
  ],
  traffic: {
    side: "left",
    vehicles: ["boxy two-tone Japanese taxis with a lamp on the roof and an automatic rear door", "small kei cars and kei vans", "delivery scooters", "city buses", "bicycles"],
    rules: ["traffic drives on the LEFT side of the road", "no American or European cars, no yellow cabs"],
  },
  signage: {
    script: "Japanese (kanji and kana), a little English on station signs",
    words: ["ramen", "karaoke", "pharmacy", "open 24 hours", "izakaya", "sushi", "cafe", "books"],
    rules: ["generic shop words only, never a real brand name or logo", "signs at a distance or an angle so no text is read up close", "no gibberish lettering near the camera"],
  },
  crowd: {
    who: "commuters, students, tourists, office workers, a few older locals",
    movement: "distinct individuals walking with purpose, mostly in two directions on crossings, natural spacing; nobody stops suddenly; a few glance at the camera, nobody stares",
    clothing: "dark coats and suits, casual layers, some face masks, umbrellas when it rains",
  },
  light: ["neon and LED screens at night", "white convenience-store light spilling onto the pavement", "wet surfaces reflect the colours", "daylight is soft and grey-blue between the buildings"],
  streetFurniture: ["crossing signals with chirp speaker boxes", "metal guard rails", "overhead power lines", "drink vending machines", "rows of parked bicycles", "tactile yellow paving", "convex traffic mirrors"],
  weatherVariants: [
    { id: "rain", text: "light rain: wet asphalt mirroring the lights, clear umbrellas, rain streaks in the lights" },
    { id: "clear_night", text: "a clear dry night, crisp light" },
  ],
  camera: ["eye level or a low angle, never drone-high (drone shots read fake)", "24 to 35 mm for wides, 50 mm beside the hero, 85 mm for the face", "handheld or tracking at walking pace"],
  negatives: ["cars driving on the right", "yellow New York cabs", "real brand logos", "readable gibberish text close to the camera", "merged or duplicated people in the crowd", "an empty street", "a drone-high view"],
  source: "hand",
};
