export function renderSize(cssWidth, cssHeight, deviceDpr, quality, autoMobile, hardwareLimit) {
  const low=quality==='low';
  const maxRatio=low ? (autoMobile?1.5:1) : 2;
  const maxPixels=low ? 900000 : 4200000;
  const w=Math.max(1,cssWidth),h=Math.max(1,cssHeight);
  const ratio=Math.min(deviceDpr || 1,maxRatio,Math.sqrt(maxPixels/(w*h)),hardwareLimit/w,hardwareLimit/h);
  return {width:Math.max(1,Math.floor(w*ratio)),height:Math.max(1,Math.floor(h*ratio)),ratio};
}

// Convert both edges of the CSS rectangle once. The portrait viewport and scissor
// then share exact integer drawing-buffer coordinates even at fractional layout widths.
export function portraitPixels(outer,inset,width,height) {
  if(!outer.width || !outer.height)return null;
  const x=value=>Math.min(width,Math.max(0,Math.round((value-outer.left)/outer.width*width)));
  const y=value=>Math.min(height,Math.max(0,Math.round((outer.bottom-value)/outer.height*height)));
  const left=x(inset.left), right=x(inset.right), bottom=y(inset.bottom), top=y(inset.top);
  return right>left && top>bottom ? {x:left,y:bottom,width:right-left,height:top-bottom} : null;
}
