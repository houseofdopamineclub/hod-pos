// One catalogue for the CRM, both order pickers, customer wallet and walletOrder.
// A section is a display group, not the item's financial classification.
export function createNyeMenu(){
  const id='nye-special-2026', labels=['FOOD','DRINKS','SMOKE','NAB','SIGNATURE PLATTER','SIGNATURE COMBO'];
  const rows=[];
  function group(tab,cat,type,lines){
    for(const line of lines.split('\n')){
      const [raw,price,source,bottle]=line.split('|');
      const n=raw.replace(/^!/,'');
      function add(name,p){
        const food=type==='food';
        rows.push({n:name,p:Number(p),tab,cat,t:food?'food':'drink',alc:type==='alc',
          ...(food?{v:!raw.startsWith('!')}:{}),source:source||n,base:n});
      }
      if(bottle){add(n+' (60 ml)',price);add(n+' (Bottle)',bottle)}else add(n,price);
    }
  }
  group(0,'Soup','food',`Hot & Sour Veg|250|Hot & Sour Soup Veg
!Hot & Sour Chicken|300|Hot & Sour Soup Chicken`);
  group(0,'Salad','food',`Indian Farmhouse Salad|350
Watermelon Ricotta Salad|450`);
  group(0,'Veg Appetizer','food',`Zafran Malai Broccoli|500|Zafran Malai Brocolli
Chimichurri Paneer Tikka|550|Chimichuri Paneer Tikka
Kung Pao Paneer|550
Charcoal Cheese Cream Dumpling|600
Veg Gyoza|400
Cheese Wonton|550
Corn Cheese Bites|400
French Fries – Salted|400|Salted French Fries
French Fries – Peri Peri|400|Peri Peri French Fries
Mushroom Pepper Dry|550
!Egg Pakoda|450`);
  group(0,'Non-Veg Appetizer','food',`!Drums of Heaven|600
!Guntur Chicken Tikka|600
!Murgh Malai Tikka|600
!Peri Peri Chicken Skewer|600
!Hot & Spicy Chicken Wings|600
!Beer Chilli Chicken|600
!Pepper Chicken|600|Pepper Chicken Dry
!Pepper Mutton|800
!Hot Garlic Prawns|750|Hot Garlic Chilli Prawns
!Butter Garlic Prawns & Broccoli|700|Butter Garlic Prawns & Brocolli
!Tawa Anjal Fish|900|Tawa Fry Anjal Fish`);
  group(0,'Main Course','food',`Thai Curry – Veg|550|Thai Curry Veg with Jasmine Rice
!Thai Curry – Chicken|600|Thai Curry Chicken with Jasmine Rice
Kadhai Paneer|500
Sabzi Miloni|400|Sabji Meloni
Dal Tadke Wali|350
!Kadhai Chicken|550
!HOD Special Chicken Curry|600
!Grilled Chicken Mushroom Pepper Sauce|600|Grilled Chicken With Mushroom Pepper Sauce`);
  group(0,'Pasta','food',`Arrabbiata Penne – Veg|600|Arrabiata Sauce Penne Pasta Veg
!Arrabbiata Penne – Chicken|650|Arrabiata Sauce Penne Pasta Chicken
Alfredo Penne – Veg|600|Alfredo Sauce Penne Pasta Veg
!Alfredo Penne – Chicken|650|Alfredo Sauce Penne Pasta Chicken`);
  group(0,'Rice & Noodles','food',`Fried Rice Schezwan Veg|400|Schezwan Veg Fried Rice
Fried Rice Cilantro Veg|425|Brunt Garlic Cilantro Fried Rice Veg
!Fried Rice Cilantro Chicken|450|Brunt Garlic Cilantro Fried Rice Chicken
!Chicken Fried Rice – Schezwan|450|Schezwan Chicken Fried Rice
Veg Noodles Cilantro|400|Brunt Garlic Cilantro Noodles Veg
!Chicken Noodles – Cilantro|450|Brunt Garlic Cilantro Noodles Chicken
Jeera Rice|250
Steamed Rice|250|Steam Rice`);
  group(0,'Biryani','food',`Veg Biryani|500
!Chicken Biryani|550|Chicken Dum Biryani
!Mutton Biryani|750`);
  group(0,'Indian Bread','food',`Roti|70|Roti Plain
Kulcha|75|Kulcha Plain
Naan|95|Naan Plain`);
  group(0,'Pizza','food',`Italian Veggie Pizza|700
!BBQ Chicken Pizza|800
!Pesto Seafood Pizza|850`);
  group(0,'Desserts','food',`Brownie with Ice Cream|550|Chocolate Brownie With Ice Cream
Tres Leches|450
Lotus Biscoff Cheesecake|550|Lotus Biscoff Cheese Cake
Ice Cream|260
Plum Cake|600`);
  group(1,'Beer & Cocktails','alc',`Corona (330 ml)|700|Corona
Hoegaarden (330 ml)|700|Hoegaarden
Kingfisher Ultra Max (330 ml)|550|Kingfisher Ultra Max
Budweiser Magnum (330 ml)|600|Budwiser Magnum
Budweiser Premium (330 ml)|500|Budwiser Premium
Kingfisher Ultra (330 ml)|500|Kingfisher Ultra
Breezer|500
Long Boot Iced Tea (500 ml)|1300|Long Boot Iced Tea
Bullfrog (500 ml)|1300|Bull Frog (Glass)
Long Island Iced Tea (500 ml)|1300|Long Island Ice Tea (Glass)
Long Beach Iced Tea (500 ml)|1300|Long Beach Ice Tea (Glass)`);
  group(3,'Soft Beverages','nab',`Water Bottle|100
Fresh Lime Soda|260
Fresh Lime Water|260
Red Bull|455
Coke|150
Sprite|150
Soda|150
Ginger Ale|300
Tonic Water|300
Diet Coke|300`);
  group(1,'Tequila / Liqueurs','alc',`Jägermeister|1960|Jagermiester (30ml)|21000
Baileys Irish Cream|1380|Baileys Irish Cream (30ml)|14500
Amarula Cream|1120|Amarula 30 ml|12000
Camino Gold|1378||14500
Camino Silver|1378||14500
Patrón|2980||30000
Desmondji Agave 51|1200||12750`);
  group(1,'Shots','alc',`Jägerbomb (Shot)|1050|Jager Bomb
Fireball (Shot)|325|FREBALL CINNAMON SHOT`);
  group(1,'Vodka','alc',`Stoli The Vodka|1508|Stolichanya Vodka (30ml)|16000
U’Luvka Vodka|1760|ULUVKA Vodka 30ml|18500
Beluga Export|2938||29000
Roberto Cavalli Vodka|2316||23000
Absolut|1144|Absolut (30ml)|12500
Smirnoff Red|930|Smirnoff Red (30ml)|10000`);
  group(1,'Blended Whiskey','alc',`Teacher’s Highland Cream|990|Teachers Highland Cream (30ml)|10500
Black & White|990|Black And White (30ml)|10500
100 Pipers|990|100 Pipers (30ml)|10500
Jack Daniel’s|1800|Jack Daniels (30ml)|19000
Jack Daniel’s Honey|1800|Jack Daniels Honey 30ml|19000
Yello Designer|1200|Yellow Designer Whiskey (30ml)|12500`);
  group(1,'Single Malt','alc',`Jura|1800|Jura (30ml)|20000
Glenlivet 12 YO|2100|Glenlivet 12 Yrs (30ml)|22000
Glenfiddich 12 YO|2150|Glenfiddich 12 Yrs (30ml)|22500
Scottish Leader|850|Scottish Leader (30ml)|9000`);
  group(1,'Gin','alc',`Great Indian|1000|Great Indian Gin (30ml)|10500
Bombay Sapphire|1528|Bombay Sapphire (30ml)|16000
Beefeater Gin|1180|Beefeater (30ml)|12500`);
  group(1,'Rum','alc',`Bacardi Carta Blanca|910|Bacardi Carta Blanca (30ml)|9500
Bacardi Orange|910|Bacardi Orange (30ml)|9500
Bacardi Lemon|910|Bacardi Lemon (30ml)|9500
Old Monk Dark|546|Old Monk Dark (30ml)|5500`);
  group(3,'Mocktails','nab',`Fruit Punch|450
Blue Lagoon|450
HOD Special|450`);
  group(1,'Red / White Wine','alc',`Big Banyan Shiraz Red (Glass)|715|Big Banyan Shiraz
Big Banyan Chardonnay White (Glass)|715|Big Banyan Chardonnay Glass
Big Banyan Rosé (Glass)|715|Big Banyan Rose Glass`);
  group(1,'Sparkling Wine','alc',`Chandon Brut (Bottle)|8450|Chandon Brut`);
  group(4,'Signature NYE Selections','food',`Veg Bingo Platter|1950
!Tawa Pomfret|910|Tawa Fry Pomfret
!Smoke & Flame Platter|2999
!Sizzling Soy & Pepper Mutton|799
!Seafood Platter|3249
!Mutton Uruval|799|Mutton Urval
!Tandoori Pomfret|910
!Soft Shell Chilli Crabs|649|Soft sell crabs chilli butter gaarlic`);
  const starters=['Drums of Heaven','Guntur Chicken Tikka','French Fries','Mushroom Pepper Dry'];
  function combo(p,bottles){
    const name='Signature Combo ₹'+p.toLocaleString('en-IN');
    const groups=bottles?[
      ['Bottle',1,bottles.split('|')],['Mixers',2,['Coke','Sprite','Soda'],true]
    ]:[['Cocktails',3,['Long Island Iced Tea','Bullfrog','Long Boot Iced Tea','Cosmopolitan']],['Mocktails',2,['Fruit Punch','Blue Lagoon','HOD Special']]];

    rows.push({n:name,base:name,source:name,tab:5,cat:'Signature Combo',t:'drink',alc:true,p,groups,included:starters,extra:bottles?'3 water bottles + ice':''});
  }
  combo(12500,'Teacher’s Highland Cream|Black & White|100 Pipers|Smirnoff Red');
  combo(24000,'Jack Daniel’s|Jack Daniel’s Honey|U’Luvka Vodka|Jura|Glenlivet 12 YO|Glenfiddich 12 YO');
  combo(17000,'Camino Gold|Camino Silver|Baileys Irish Cream|Bombay Sapphire|Stoli The Vodka');
  combo(6000);
  const norm=s=>String(s||'').normalize('NFD').toLowerCase().replace(/[^a-z0-9]/g,'');
  function hydrate(raw,blocked,edits={}){
    const lookup=new Map();
    for(const it of raw){const key=norm(it.n);if(!lookup.has(key)) lookup.set(key,[]);lookup.get(key).push(it)}
    // Only the published cigarette lines inherit normal prices. Never trust a submitted price.
    const cigarettes=[];
    for(const it of raw){
      if(it.menuTab!=='smoke'||!/^cigarettes?$/i.test((it.menuSection||'').trim())||!it.n?.trim()||!Number.isFinite(it.p)||it.p<=0)continue;
      if(rows.some(r=>r.n===it.n)||cigarettes.some(r=>r.n===it.n))continue;
      cigarettes.push({n:it.n,p:it.p,source:it.n,base:it.n,tab:2,cat:'Cigarettes',t:'drink',alc:false});
    }
    // Photo-only aliases: never inherit the regular price, size, availability or tax from a photo.
    const photos={'Patrón':'Patron Silver (30ml)','Beluga Export':'Beluga (30ml)','Breezer':'Breezer Cranberry'};
    const result=rows.concat(cigarettes).map(r=>{
      const names=[...new Set([r.n,r.source,r.base])];
      const candidates=names.flatMap(n=>lookup.get(norm(n))||[]);
      const photo=candidates.concat(lookup.get(norm(photos[r.base]))||[]).find(i=>i.imageUrl&&/^https:\/\//.test(i.imageUrl));
      // A retired FRENCH FRIES SALTED duplicate is not the published Salted French Fries SKU.
      const useSource=r.n==='French Fries – Salted'&&lookup.has(norm(r.source));
      const stockRows=useSource?lookup.get(norm(r.source)):candidates;
      const out=(useSource?[r.source]:names).some(blocked)||stockRows.some(i=>blocked(i.n))||[...new Set(stockRows.map(i=>norm(i.n)))].some(k=>lookup.get(k).every(i=>i.oos||i.available===false||i.active===false));
      const edit=edits?.[r.n]||{};
      const p=Number.isInteger(edit.price)&&edit.price>0&&edit.price<=999999?edit.price:r.p;
      // The original title is the persistent key, not the current displayed price.
      const n=r.groups&&p!==r.p?'Signature Combo ₹'+p.toLocaleString('en-IN')+' (#'+(rows.filter(x=>x.groups).indexOf(r)+1)+')':r.n;
      const cat=(r.cat==='Veg Appetizer'||r.cat==='Non-Veg Appetizer')&&typeof edit.veg==='boolean'?(edit.veg?'Veg Appetizer':'Non-Veg Appetizer'):r.cat;
      return {...r,cat,key:r.n,basePrice:r.p,n,p,manualOut:edit.out===true,manualAvailable:edit.available===true,inheritedOut:out,
        out:edit.out===true||(edit.available!==true&&out),
        ...([1,3,5].includes(r.tab)&&['rt_bar','ff_bar'].includes(edit.bar)?{nyeBar:edit.bar}:{}),
        ...(r.t==='food'&&typeof edit.veg==='boolean'?{v:edit.veg}:{}),
        ...(r.t==='food'&&['kitchen','rt_kitchen'].includes(edit.kitchen)?{nyeKitchen:edit.kitchen}:{}),
        imageUrl:photo?.imageUrl,imageFit:photo?.imageFit};
    });
    for(const r of result.filter(i=>i.groups)){
      const required=starters.map(n=>result.find(i=>i.n===(n==='French Fries'?'French Fries – Salted':n)));
      r.unavailable=starters.filter((n,j)=>!required[j]||required[j].out||(n==='French Fries'&&!required[j].manualAvailable&&!lookup.has(norm(required[j].source))&&blocked(n)));
      if(r.extra&&result.some(i=>i.n==='Water Bottle'&&i.out))r.unavailable.push('Water Bottle');
      if(r.unavailable.length)r.out=true;
      r.nyePrep=starters.map((n,i)=>({n,v:required[i].v,...(required[i].nyeKitchen?{nyeKitchen:required[i].nyeKitchen}:{})}));
      r.groups=r.groups.map(([label,count,options,repeat])=>{
        const available=options.filter(n=>{
          const line=result.find(i=>i.n===n||i.n===n+' (Bottle)'||i.n===n+' (500 ml)');
          return !line?.out && (line?.manualAvailable || !blocked(n));
        });
        if(available.length<(repeat?1:count)){r.out=true;r.unavailable.push(label)}
        return [label,count,available,repeat];
      });
    }
    return result;
  }
  // The same canonical description reaches cart, bill and KOT. Never accept free-form combo options.
  function configure(row,choices){
    if(!row.groups||choices.length!==row.groups.length||row.out)return null;
    const parts=[];
    for(const [i,[label,count,options,repeat]] of row.groups.entries()){
      const picks=choices[i];
      if(!Array.isArray(picks)||picks.length!==count||(!repeat&&new Set(picks).size!==count)||picks.some(n=>!options.includes(n)))return null;
      parts.push(label+': '+picks.join(' + '));
    }
    parts.push('Starters: '+starters.join(' + '));
    return row.n+' / '+parts.join(' / ')+(row.extra?' / '+row.extra:'');
  }
  function resolve(menu,n){
    if(typeof n!=='string'||n.length>320)return null;
    const [title,...parts]=n.split(' / ');
    const row=menu.find(i=>i.n===title&&!i.out);if(!row)return null;
    if(row.groups){
      const picks=parts.slice(0,row.groups.length).map(p=>p.slice(p.indexOf(': ')+2).split(' + '));
      if(configure(row,picks)!==n)return null;
    }else if(n!==title)return null;
    const prep=row.groups?(row.nyePrep||starters.map(n=>({n,v:n==='French Fries'||n==='Mushroom Pepper Dry'}))):null;
    return {n,p:row.p,cat:row.cat,t:row.t,alc:row.alc,...(row.nyeKitchen?{nyeKitchen:row.nyeKitchen}:{}),...(prep?{nyePrep:prep,nyeBar:row.nyeBar||"floor"}:row.nyeBar?{nyeBar:row.nyeBar}:{}),...(row.v===undefined?{}:{v:row.v})};
  }
  // Never change the billed item. Expand only for KOT, reprint and void notices.
  // Historical rounds carry two choices; use the actual recorded portion list.
  function prepLines(items){
    return items.flatMap(it=>{
      if(!it.n.startsWith('Signature Combo ₹')||!it.n.includes(' / Starters: '))return [it];
      const names=it.n.split(' / Starters: ')[1].split(' / ')[0].split(' + ');
      if(![2,4].includes(names.length)||new Set(names).size!==names.length||names.some(n=>!starters.includes(n)))return [it];
      return [it,...names.map(n=>{
        const detail=it.nyePrep?.find(p=>p.n===n);
        return {n,p:0,qty:it.qty,t:'food',alc:false,cat:'Included starter',v:detail?.v??(n==='French Fries'||n==='Mushroom Pepper Dry'),
          ...(detail?.nyeKitchen?{nyeKitchen:detail.nyeKitchen}:{}),note:'Included · '+it.n.split(' / ')[0]};
      })];
    });
  }
  // Regular inventory is opt-in via the published Liquor category. Recipe keys
  // stay constant when prices change; no NYE overrides or dates are consulted.
  const recipes=rows.filter(r=>r.groups).sort((a,b)=>a.p-b.p);
  const packages=recipes.map((r,i)=>({n:'Signature Combo '+(i+1),p:r.p,t:'drink',alc:true}));
  function regular(raw,override){
    return packages.flatMap(({n:key},i)=>{
      const item=raw.find(r=>r.menuTab==='liquor' && r.menuSection==='Signature Combo' && r.n===key);
      const flags=override(key)||{};
      if(!item || !Number.isSafeInteger(item.p) || item.p<1 || item.active===false || item.available===false || (flags.outOfStock??item.oos))return [];
      const recipe=recipes[i];
      const n='Signature Combo ₹'+item.p.toLocaleString('en-IN')+' (#'+(i+1)+')';
      const nyePrep=starters.map(name=>({n:name,v:name==='French Fries'||name==='Mushroom Pepper Dry',
        ...(name==='French Fries'?{nyeKitchen:'rt_kitchen'}:{})}));
      return [{...recipe,n,key,tab:1,p:item.p,nyePrep,nyeBar:flags.rtBar===false?'ff_bar':'floor'}];
    });
  }
  return {id,labels,rows,hydrate,configure,resolve,prepLines,packages,regular};
}

export function chooseNyeCombo(menu,row,add){
  const dialog=document.createElement('dialog');
  dialog.className='nye-options';dialog.setAttribute('aria-label',row.n);
  function el(parent,tag,text=''){
    const node=document.createElement(tag);node.textContent=text;parent.appendChild(node);return node;
  }
  el(dialog,'style',`
    dialog.nye-options{position:fixed;inset:0;margin:auto;width:min(93vw,460px);max-height:90vh;max-height:90dvh;overflow:auto;overscroll-behavior:contain;background:#fbf5ea;color:#17121b;border:2px solid;border-radius:16px;box-shadow:5px 5px #17121b;padding:0;font:600 15px/1.24 system-ui;text-align:left}
    .nye-options::backdrop{background:#19142088}
    .nye-options *{box-sizing:border-box}
    .nye-options header,.nye-options footer{position:sticky;z-index:1;display:flex;align-items:center;gap:10px;background:#fbf5ea;padding:12px 15px}
    .nye-options header{top:0;font-size:18px;font-weight:900;border-bottom:2px solid;background:#ffda52;justify-content:space-between}
    .nye-options footer{bottom:0;border-top:2px solid}
    .nye-options section{margin:14px 15px 17px}
    .nye-options h3{margin:0 0 8px;display:flex;justify-content:space-between;align-items:center;font:850 16px system-ui}
    .nye-options small{font:700 12px system-ui}
    .nye-options .choices{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
    .nye-options button{color:#17121b;cursor:pointer;font:700 14px/1.15 system-ui;background:white;padding:8px;border:2px solid #17121b;border-radius:9px;min-height:42px;text-align:left;display:flex;align-items:center;gap:7px;overflow-wrap:anywhere}
    .nye-options button:focus-visible{outline:3px solid #6241b9;outline-offset:1px}
    .nye-options button[aria-pressed=true]{background:#ff90e8;box-shadow:2px 2px #17121b}
    .nye-options button span{flex:none;display:grid;place-items:center;width:19px;height:19px;border-radius:5px;border:1.5px solid;background:#fff;font-size:13px}
    .nye-options button[aria-pressed=true] span{background:#17121b;color:white;border-color:#17121b}
    .nye-options footer button{justify-content:center;padding:10px 14px}
    .nye-options footer button:last-child{flex:1;background:#ff90e8;box-shadow:2px 2px #17121b}
    .nye-options footer button:disabled{background:#eee9df;color:#605b55;box-shadow:none;cursor:default}
    .nye-options .included{border-top:1px solid #c9c4bc;padding-top:12px;margin-bottom:12px}
    .nye-options .included div{display:flex;align-items:center;gap:9px;padding:4px 0;font:650 14px/1.3 system-ui}
    .nye-options .included b{display:grid;place-items:center;border-radius:50%;width:19px;height:19px;background:#007a49;color:white;font:900 13px system-ui}
    .nye-options footer strong{font:900 17px system-ui;white-space:nowrap}
  `);
  const heading=el(dialog,'header',row.n);
  const close=el(heading,'button','✕');close.setAttribute('aria-label','Close');close.onclick=()=>dialog.close();
  const picks=row.groups.map(()=>[]),updates=[];
  row.groups.forEach(([label,count,options,repeat],i)=>{
    const section=el(dialog,'section');section.setAttribute('aria-label',label);
    const h=el(section,'h3',label);const status=el(h,'small');status.setAttribute('aria-live','polite');
    const list=el(section,'div');list.className='choices';
    const buttons=options.map(name=>{
      const btn=el(list,'button');const mark=el(btn,'span');mark.setAttribute('aria-hidden','true');btn.append(name);
      btn.onclick=()=>{
        const chosen=picks[i],idx=chosen.indexOf(name);
        if(count===1)picks[i]=[name];
        else if(idx>=0 && (!repeat||chosen.length===count))chosen.splice(idx,1);
        else if(chosen.length<count)chosen.push(name);
        else {status.textContent='Deselect one first';return;}
        refresh();
      };
      return ()=>{const qty=picks[i].filter(v=>v===name).length;btn.setAttribute('aria-pressed',String(qty>0));mark.textContent=qty>1?'×'+qty:qty?'✓':'';btn.setAttribute('aria-label',name+(qty>1?' × '+qty:''))};
    });
    if(repeat)el(section,'small','Tap twice for two of the same mixer.');
    updates.push(()=>{const left=count-picks[i].length;status.textContent=left?`Choose ${left}${picks[i].length?' more':''}`:`✓ ${count} selected`;buttons.forEach(fn=>fn())});
  });
  function included(title,items){
    const section=el(dialog,'section');section.className='included';el(section,'h3',title);
    for(const name of items){
      const line=el(section,'div');el(line,'b','✓').setAttribute('aria-hidden','true');line.append(name);
    }
  }
  included('Starters included',row.included);
  if(row.extra)included('Also included',['3 water bottles','Ice']);
  const footer=el(dialog,'footer');el(footer,'strong','₹'+row.p.toLocaleString('en-IN'));
  const submit=el(footer,'button');
  function refresh(){updates.forEach(fn=>fn());const left=row.groups.reduce((sum,g,i)=>sum+g[1]-picks[i].length,0);submit.disabled=left>0;submit.textContent=left?`${left} left to choose`:'Add to order';}
  submit.onclick=()=>{const name=menu.configure(row,picks);if(name&&dialog.open){dialog.close();add(name)}};
  refresh();dialog.onclose=()=>dialog.remove();document.body.appendChild(dialog);dialog.showModal();return dialog;
}
