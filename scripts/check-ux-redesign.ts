import { readFileSync } from "fs";
const read=(p:string)=>readFileSync(p,"utf8");
let fail=0; const check=(n:string,ok:boolean)=>{console.log(`${ok?"PASS":"FAIL"} ${n}`); if(!ok)fail++;};
const dash=read("src/app/dashboard/page.tsx");
check("my picks", dash.includes("My picks"));
check("metals explained", dash.includes("How to read this page"));
check("no accent stripes", !/border-[lr]-/.test(dash));
check("homepage untouched marker", read("src/app/(public)/page.tsx").includes("<HeroSlider"));
process.exit(fail?1:0);
