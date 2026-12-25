(function(){
  var K="mealbox_theme",r=document.documentElement;
  function get(){try{return localStorage.getItem(K)||"dark";}catch(e){return "dark";}}
  function apply(t){r.setAttribute("data-theme",t);var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute("content",t==="light"?"#f2f6f2":"#121816");var b=document.getElementById("themeFab");if(b){b.textContent=t==="light"?"\u{1F319}":"\u2600\uFE0F";b.setAttribute("aria-label",t==="light"?"Switch to dark theme":"Switch to light theme");}}
  apply(get());
  document.addEventListener("DOMContentLoaded",function(){
    var b=document.createElement("button");b.id="themeFab";b.className="theme-fab";b.type="button";
    b.onclick=function(){var t=get()==="light"?"dark":"light";try{localStorage.setItem(K,t);}catch(e){}apply(t);};
    document.body.appendChild(b);apply(get());r.setAttribute("data-layout",document.querySelector(".sidebar")?"admin":"app");
  });
})();
