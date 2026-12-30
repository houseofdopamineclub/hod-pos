export type NyeRow = {n:string; p:number; tab:number; cat:string; t:'food'|'drink'; alc:boolean; v?:boolean; out?:boolean; groups?:[string,number,string[],boolean?][];extra?:string; imageUrl?:string;imageFit?:'cover'|'contain'};
export function createNyeMenu():{id:string;labels:string[];rows:NyeRow[];hydrate(raw:unknown[],blocked:(n:string)=>boolean):NyeRow[];resolve(menu:NyeRow[],name:string):Pick<NyeRow,'n'|'p'|'t'|'alc'|'v'|'cat'>|null};
export function chooseNyeCombo(menu:ReturnType<typeof createNyeMenu>,row:NyeRow,add:(name:string)=>void):HTMLDialogElement;
