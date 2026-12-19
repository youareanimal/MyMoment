// Sample the rightmost visible pixels of the existing lazy-loaded poster. No extra fetch.
const cols=24, rows=24, bands=8;
const cache=new Map<string,string>();
export function rightEdgeGradient(pixels:Uint8ClampedArray):string{
 const stops:{i:number,rgb:number[]}[]=[];
 for(let i=0;i<bands;i++){
  const y=Math.round(i*(rows-1)/(bands-1));
  let r=0,g=0,b=0,count=0;
  for(let j=Math.max(0,y-3);j<=Math.min(rows-1,y+3);j++){
   let hits=0;
   // On a transparent pose, walk inwards to find its right silhouette edge.
   for(let x=cols-1;x>=0&&hits<6;x--){
    const p=4*(j*cols+x),alpha=pixels[p+3];
    if(alpha<70)continue;
    const weight=alpha*(1+(5-hits++)*.34);
    r+=pixels[p]*weight;g+=pixels[p+1]*weight;b+=pixels[p+2]*weight;count+=weight;
   }
  }
  if(count)stops.push({i,rgb:[r,g,b].map(c=>Math.round(c/count))});
 }
 if(!stops.length)return "";
 // Duplicate the nearest valid sample at blank endpoints; interpolate gaps.
 if(stops[0].i!==0)stops.unshift({i:0,rgb:stops[0].rgb});
 const last=stops[stops.length-1];
 if(last.i!==bands-1)stops.push({i:bands-1,rgb:last.rgb});
 return "linear-gradient(to bottom,"+stops.map(({i,rgb})=>"rgb("+rgb.join(" ")+") "+(100*i/(bands-1)).toFixed(2)+"%").join(",")+")";
}

export function applyPosterRightEdge(image:HTMLImageElement){
 const target=image.closest(".stripe")?.querySelector<HTMLElement>(".matchAmbientExtension");
 if(!target||!image.naturalWidth||!image.naturalHeight)return;
 const url=image.currentSrc||image.src;
 let gradient=cache.get(url);
 if(gradient===undefined){
  try{
   const canvas=document.createElement("canvas");
   canvas.width=cols;canvas.height=rows;
   const ctx=canvas.getContext("2d",{willReadFrequently:true});
   if(!ctx)return;
   ctx.drawImage(image,0,0,cols,rows);
   gradient=rightEdgeGradient(ctx.getImageData(0,0,cols,rows).data);
  }catch{gradient="";} // A cross-origin image without CORS still renders normally.
  if(cache.size>=384){const oldest=cache.keys().next().value;if(oldest!==undefined)cache.delete(oldest);}
  cache.set(url,gradient);
 }
 if(!gradient)return;
 target.style.setProperty("--mmp-rear-edge-colors",gradient);
 target.setAttribute("data-has-edge","");
}
