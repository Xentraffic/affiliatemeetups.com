import { chromium, devices } from '/home/remi/amu-home-redesign-20261125/src/platform/community/node_modules/playwright-core/index.mjs';
const CHROME='/home/remi/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';
const BASE=process.env.BASE;
const OUT='/home/remi/amu-home-redesign-20261125/evidence';
const b=await chromium.launch({executablePath:CHROME,args:['--no-sandbox']});
let fail=0; const ok=(c,m)=>{console.log((c?'PASS  ':'FAIL  ')+m); if(!c)fail++;};

for (const [vp,opts] of [['desktop',{viewport:{width:1440,height:1100}}],['mobile',devices['iPhone 13']]]) {
  const ctx=await b.newContext(opts); const page=await ctx.newPage();
  const erreurs=[]; page.on('console',m=>{if(m.type()==='error')erreurs.push(m.text().slice(0,100));});
  await page.goto(`${BASE}/community`,{waitUntil:'networkidle',timeout:45000});
  await page.waitForTimeout(1200);
  const v=await page.evaluate(()=>{
    const imgs=[...document.images].map(i=>i.currentSrc||i.src).filter(Boolean);
    const noms=imgs.map(u=>u.split('/').pop().replace(/-(640|1120)\.webp$/,''));
    const comptes={}; for(const n of noms) comptes[n]=(comptes[n]||0)+1;
    const posts=document.querySelector('#posts');
    return {
      scenes: noms.filter(n=>n.startsWith('amu-scene')),
      repetees: Object.entries(comptes).filter(([,n])=>n>1),
      rotateur: !!document.querySelector('.hero-rotator'),
      railPhoto: !!document.querySelector('.rail-photo'),
      railCta: !!document.querySelector('.rail-cta'),
      hautDuFil: posts ? Math.round(posts.getBoundingClientRect().top) : null,
      hauteurEcran: innerHeight,
    };
  });
  ok(v.rotateur===false, `[${vp}] /community : le diaporama a disparu`);
  ok(v.railPhoto===false, `[${vp}] /community : la photo répétée du rail a disparu`);
  ok(v.railCta===true || vp==='mobile', `[${vp}] /community : le CTA compact est là`);
  ok(v.scenes.length===0, `[${vp}] /community : aucune scène IA :: ${JSON.stringify(v.scenes)}`);
  ok(v.repetees.length===0, `[${vp}] /community : aucune image répétée :: ${JSON.stringify(v.repetees)}`);
  // Budget mesuré. Référence AVANT ces changements, iPhone 13 : 858px pour un
  // écran de 664px. Ce n'est pas un seuil esthétique choisi au hasard : c'est
  // un garde anti-régression sur un nombre qu'on a relevé.
  const budget = vp === 'mobile' ? 760 : 520;
  ok(v.hautDuFil !== null && v.hautDuFil <= budget,
    `[${vp}] le fil remonte :: ${v.hautDuFil}px (budget ${budget}px, mesuré à 858px avant)`);
  ok(erreurs.length===0, `[${vp}] aucune erreur console :: ${JSON.stringify(erreurs)}`);
  await page.screenshot({path:`${OUT}/community-${vp}.png`,fullPage:false});

  // l'accueil statique
  await page.goto('file:///home/remi/amu-home-redesign-20261125/src/site/index.html',{waitUntil:'load'});
  await page.waitForTimeout(600);
  const h=await page.evaluate(()=>{
    const srcs=[...document.images].map(i=>(i.getAttribute('src')||''));
    const noms=srcs.map(u=>u.split('/').pop()).filter(Boolean);
    const comptes={}; for(const n of noms) comptes[n]=(comptes[n]||0)+1;
    return {
      scenes:noms.filter(n=>n.startsWith('amu-scene')),
      repetees:Object.entries(comptes).filter(([,n])=>n>1),
      illustrations:[...document.querySelectorAll('.illus,.campaign-disclosure')].map(e=>e.textContent.trim()),
    };
  });
  ok(h.repetees.length===0, `[${vp}] accueil : aucune image répétée :: ${JSON.stringify(h.repetees)}`);
  ok(new Set(h.scenes).size===h.scenes.length, `[${vp}] accueil : chaque scène une seule fois :: ${JSON.stringify(h.scenes)}`);
  const attendu='AI-generated illustrations. Robots represent software agents.';
  ok(h.illustrations.every(t=>t.includes(attendu)), `[${vp}] accueil : la légende unique partout :: ${h.illustrations.length} mention(s)`);
  await page.screenshot({path:`${OUT}/accueil-${vp}.png`,fullPage:true});
  await ctx.close();
}
await b.close();
console.log(fail===0?'\nTOUT PASSE':`\n${fail} ÉCHEC(S)`);
process.exit(fail?1:0);
