const root=document.getElementById("report"), button=document.querySelector("button");
function add(tag,text,parent=root){
  const el=document.createElement(tag);el.textContent=text;parent.append(el);return el;
}
function row(name,value,url,rawUrl){
  const el=add("div","");el.className="row";
  const sources=add("span","",el);
  const title=add(url?"a":"span",name,sources);
  if(url)title.href=url;
  if(rawUrl){
    const raw=add("a","View raw data ↗",sources);
    raw.className="raw-source";raw.href=rawUrl;
    raw.target="_blank";raw.rel="noopener noreferrer";
  }
  add("strong",value,el);
}
function nhtsaPage(id){return "https://www.nhtsa.gov/recalls?nhtsaId="+encodeURIComponent(id);}
function render(){
  root.replaceChildren();button.hidden=true;
  try{
    const d=JSON.parse(decodeURIComponent(location.hash.slice(1)));
    const count=n=>Number.isSafeInteger(n)&&n>=0;
    if(d.v!==1 || typeof d.car!=="string" || !count(d.complaints)||!count(d.recalls)||d.miles.length!==5||!d.miles.every(count))throw Error();
    document.title="AfterBadge | "+d.car;
    add("h1",d.car);
    add("p",d.sample?"Sample data for the AfterBadge demo.":"Shared snapshot · Values come from the link and may have been edited. Check NHTSA for current records."+(d.date?" Synced "+new Date(d.date).toLocaleDateString()+".":""));
    row("Owner complaints",d.complaints);row("Recall campaigns",d.recalls);
    if(d.issues.length)add("h2","Reported problems · up to five groups");
    for(const [name,n,id] of d.issues.slice(0,5)){
      const valid=!d.sample&&/^\d+$/.test(id);
      row(name,n,valid?nhtsaPage(id):null,valid?"https://api.nhtsa.gov/complaints/odinumber?odinumber="+id:null);
    }
    if(d.parts.length)add("h2","Most reported parts");
    for(const [name,n] of d.parts.slice(0,5))row(name,n);
    if(d.miles.some(Boolean)){
      add("h2","Mileage mentioned in complaints");
      d.miles.forEach((n,i)=>row(["Under 25k","25k to <50k","50k to <75k","75k to <100k","100k+"][i]+" mi",n));
    }
    if(d.campaigns.length)add("h2","Recall campaigns · up to five");
    for(const [name,id] of d.campaigns.slice(0,5))row(name||"Recall",id,d.sample?null:nhtsaPage(id),d.sample?null:"https://api.nhtsa.gov/recalls/campaignNumber?campaignNumber="+encodeURIComponent(id));
    add("p","One complaint can mention several parts. These counts describe owner reports and cannot establish failure rates or diagnoses.");
    button.hidden=false;
    if(location.search==="?print=1")setTimeout(()=>window.print(),250);
  }catch{
    root.replaceChildren();add("h1","Open a shared report");add("p","Copy the full summary link from a vehicle report, including everything after the #.");
    add("a","Try the demo").href="/#demo";
  }
}
button.onclick=()=>window.print();window.onhashchange=render;render();
