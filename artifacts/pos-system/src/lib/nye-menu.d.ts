export type NyeKitchen = "kitchen" | "rt_kitchen";
export type NyeEdit = {
  price?: number;
  available?: boolean;
  bar?: "rt_bar" | "ff_bar";
  out?: boolean;
  veg?: boolean;
  kitchen?: NyeKitchen;
  revision?: number;
};
export type NyeEdits = Record<string, NyeEdit>;
export type NyePrep = { n: string; v: boolean; nyeKitchen?: NyeKitchen };
export type NyeRow = {
  key?: string;
  basePrice?: number;
  manualAvailable?: boolean;
  nyeBar?: "rt_bar" | "ff_bar" | "floor";
  manualOut?: boolean;
  inheritedOut?: boolean;
  nyeKitchen?: NyeKitchen;
  included?: string[];
  nyePrep?: NyePrep[];
  unavailable?: string[];
  n: string;
  p: number;
  tab: number;
  cat: string;
  t: "food" | "drink";
  alc: boolean;
  v?: boolean;
  out?: boolean;
  groups?: [string, number, string[], boolean?][];
  extra?: string;
  imageUrl?: string;
  imageFit?: "cover" | "contain";
};
export function createNyeMenu(): {
  id: string;
  labels: string[];
  rows: NyeRow[];
  packages: {n:string;p:number;t:"drink";alc:true}[];
  regular(raw:unknown[], override:(name:string)=>{rtBar?:boolean;outOfStock?:boolean}|undefined):NyeRow[];
  prepLines(
    items: import("./firestore-hod").HodOrderItem[],
  ): import("./firestore-hod").HodOrderItem[];
  hydrate(
    raw: unknown[],
    blocked: (n: string) => boolean,
    edits?: NyeEdits,
  ): NyeRow[];
  resolve(
    menu: NyeRow[],
    name: string,
  ): Pick<
    NyeRow,
    "n" | "p" | "t" | "alc" | "v" | "cat" | "nyeKitchen" | "nyePrep" | "nyeBar"
  > | null;
};
export function chooseNyeCombo(
  menu: ReturnType<typeof createNyeMenu>,
  row: NyeRow,
  add: (name: string) => void,
): HTMLDialogElement;
