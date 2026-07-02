(function(){
var url=document.documentElement.dataset.ceUrl;
if(!url)return;
try{var w=new Worker(url)}catch(e){document.documentElement.dataset.ce="0";return}
w.onmessage=function(e){window.dispatchEvent(new CustomEvent("__ce",{detail:e.data}))};
w.onerror=function(){document.documentElement.dataset.ce="0"};
window.__chessE=w;
window.addEventListener("__ce_send",function(e){if(w)w.postMessage(e.detail)});
window.addEventListener("__ce_term",function(){if(w){w.terminate();w=null}window.__chessE=null});
document.documentElement.dataset.ce="1";
})();
