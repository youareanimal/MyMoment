import type {Video} from "./model";
import index from "./lol-client-centered.json";

type CenteredArt={file:string;faceX:number;faceY:number;height:number;anchorY:number;skin?:string;skinId?:number;src?:string};
type LoLSkin={id:number;name?:string;banner?:string;portrait?:string;artBase:boolean};
// Measured on the exact Tencent centerImg, not on the unrelated traditional splash.
const focus: Record<string, [faceX:number,faceY:number,height:number,anchorY:number]> = {
  "29000":[52.3,31.0,212,46],
  "122000":[51.1,24.0,216,52],
  "157000":[50.08,32.08,210,45],
  "555000":[49.1,33.2,214,43],
  "12000":[50.9,31.8,196,49],
  "111000":[49.45,27.2,204,47],
  "134000":[49.45,25.14,207,49],
  "134006":[51.25,33.55,201,45],
};
const official = new Map<string,string>(
  Object.entries(index).flatMap(([code,id])=>[[code.toLowerCase(),id],[String(Number(id)/1000),id]]),
);
function focal(file:string,skin?:string,actual?:{id:number;src:string}):CenteredArt {
  const [faceX,faceY,height,anchorY]=focus[file]??[50,30,201,46];
  return {file,faceX,faceY,height,anchorY,skin,skinId:actual?.id,src:actual?.src};
}

function consensus<T>(items:readonly Video[],select:(v:Video)=>T|undefined):T|undefined{
  let agreed:T|undefined;
  for (const item of items) {
    const candidate=select(item);
    if(candidate===undefined)continue;
    if(agreed!==undefined&&candidate!==agreed)return;
    agreed=candidate;
  }
  return agreed;
}

function privateSkinAsset(value:unknown,id:number,championBase:number,artBase:boolean,portrait:boolean){
  if(typeof value!=="string")return;
  const match=
    /^\/__real\/lol-skin\/([1-9]\d{0,7})(-portrait)?\.jpg$/.exec(value) ??
    /^http:\/\/moment\.localhost\/art\/lol-skin-([1-9]\d{0,7})(-portrait)?(?:\?v=\d+)?$/.exec(value) ??
    /^\/__preview\/art\/lol-skin-([1-9]\d{0,7})(-portrait)?(?:\?v=\d+)?$/.exec(value) ??
    (typeof window !== "undefined" && "__mymomentPreview" in window
      ? /^\/game-art\/lol\/(?:portraits\/[A-Za-z0-9]+\.webp|preview-[a-z0-9-]+\.jpg)$/.exec(value)
      : undefined);
  if(!match||match[0]!==value||Boolean(match[2])!==portrait)return;
  if (match[0].startsWith("/game-art/")) return value;
  const imageId=Number(match[1]);
  // A separately verified chroma base image can have the parent skin's number.
  if(imageId===id||(artBase&&imageId>championBase&&imageId<championBase+1000))return value;
}

export function matchLoLSkin(items:readonly Video[],code?:string):LoLSkin|undefined{
  if(!code||!items.length||items.some(v=>v.game!=="lol"))return;
  const championBase=Number(official.get(code.trim().toLowerCase()));
  if(!Number.isSafeInteger(championBase))return;
  let id:number|undefined;
  for(const v of items){
    if(v.skinId==null)continue;
    if(!Number.isSafeInteger(v.skinId)||v.skinId<championBase||v.skinId>=championBase+1000||
      (id!==undefined&&v.skinId!==id))return;
    id=v.skinId;
  }
  if(id===undefined)return;
  const selected=id;
  const matched=items.filter(v=>v.skinId===selected);
  const artBase=consensus(matched,(v)=>typeof v.skinArtBase==="boolean"?v.skinArtBase:undefined)===true;
  const name=consensus(matched,(v)=>typeof v.skinName==="string"?v.skinName.trim().slice(0,96)||undefined:undefined);
  return {id:selected,name,artBase,
    banner:consensus(matched,v=>privateSkinAsset(v.skinBanner,selected,championBase,artBase,false)),
    portrait:consensus(matched,v=>privateSkinAsset(v.skinPortrait,selected,championBase,artBase,true)),
  };
}
export function isFixtureMatch(items: readonly Video[]): boolean {
  return items.length > 0 && items.every(v =>
    typeof v.match==="string" && /^preview-match-\d+$/.test(v.match) &&
    typeof v.hash==="string" && /^synthetic-\d+$/.test(v.hash));
}
export function centeredHero(items:readonly Video[], code?:string,skipSkin=false):CenteredArt|undefined{
  if(items[0]?.game!=="lol"||!code)return;
  const file=official.get(code.trim().toLowerCase());
  if(!file)return;
  const actual=!skipSkin?matchLoLSkin(items,code):undefined;
  if(actual?.banner){
    const imageId=actual.banner.split("/").at(-1)!.replace(".jpg","");
    return focal(imageId,undefined,{id:actual.id,src:actual.banner});
  }
  // Synthetic preview-only labels are never used on actual recordings.
  if(file==="134000"&&!skipSkin&&!actual&&typeof window!=="undefined"&&"__mymomentPreview" in window&&
     isFixtureMatch(items)&&items.every(v=>v.previewSkinNum===6)) {
    return focal("134006","星之守护者 辛德拉");
  }
  return focal(file);
}
export const centerPath=(p:CenteredArt)=>p.src??"/game-art/lol/centered/"+p.file+".jpg";

