// One catalogue for the CRM, both order pickers, customer wallet and walletOrder.
// A section is a display group, not the item's financial classification.
export function createNyeMenu(){
  const id='nye-special-2026', labels=['FOOD','DRINK','SIGNATURE PLATTER','SIGNATURE COMBO'];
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
  group(1,'Soft Beverages','nab',`Water Bottle|100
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
  group(1,'Mocktails','nab',`Fruit Punch|450
Blue Lagoon|450
HOD Special|450`);
  group(1,'Red / White Wine','alc',`Big Banyan Shiraz Red (Glass)|715|Big Banyan Shiraz
Big Banyan Chardonnay White (Glass)|715|Big Banyan Chardonnay Glass
Big Banyan Rosé (Glass)|715|Big Banyan Rose Glass`);
  group(1,'Sparkling Wine','alc',`Chandon Brut (Bottle)|8450|Chandon Brut`);
  group(2,'Signature NYE Selections','food',`Veg Bingo Platter|1950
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
    groups.push(['Starters',2,starters]);
    rows.push({n:name,base:name,source:name,tab:3,cat:'Signature Combo',t:'drink',alc:true,p,groups,extra:bottles?'3 water bottles + ice':''});
  }
  combo(12500,'Teacher’s Highland Cream|Black & White|100 Pipers|Smirnoff Red');
  combo(24000,'Jack Daniel’s|Jack Daniel’s Honey|U’Luvka Vodka|Jura|Glenlivet 12 YO|Glenfiddich 12 YO');
  combo(17000,'Camino Gold|Camino Silver|Baileys Irish Cream|Bombay Sapphire|Stoli The Vodka');
  combo(6000);
  const norm=s=>String(s||'').normalize('NFD').toLowerCase().replace(/[^a-z0-9]/g,'');
  function hydrate(raw,blocked){
    const lookup=new Map();
    for(const it of raw){const key=norm(it.n);if(!lookup.has(key)) lookup.set(key,[]);lookup.get(key).push(it)}
    const result=rows.map(r=>{
      const names=[...new Set([r.n,r.source,r.base])];
      const candidates=names.flatMap(n=>lookup.get(norm(n))||[]);
      const photo=candidates.find(i=>i.imageUrl&&/^https:\/\//.test(i.imageUrl));
      const out=names.some(blocked)||candidates.some(i=>blocked(i.n))||[...new Set(names.map(norm))].some(k=>lookup.has(k)&&lookup.get(k).every(i=>i.oos||i.available===false||i.active===false));
      return {...r,out,imageUrl:photo?.imageUrl,imageFit:photo?.imageFit};
    });
    for(const r of result.filter(i=>i.groups)){
      if(r.extra&&result.some(i=>i.n==='Water Bottle'&&i.out))r.out=true;
      r.groups=r.groups.map(([label,count,options,repeat])=>{
        const available=options.filter(n=>!blocked(n)&&!result.some(i=>i.out && (i.n===n || i.n===n+' (Bottle)' || i.n===n+' (500 ml)')) && (n!=='French Fries'||result.some(i=>i.n.startsWith('French Fries')&&!i.out)));
        if(available.length<(repeat?1:count))r.out=true;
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
    return row.n+' / '+parts.join(' / ')+(row.extra?' / '+row.extra:'');
  }
  function resolve(menu,n){
    if(typeof n!=='string'||n.length>320)return null;
    const [title,...parts]=n.split(' / ');
    const row=menu.find(i=>i.n===title&&!i.out);if(!row)return null;
    if(row.groups){
      const picks=parts.slice(0,3).map(p=>p.slice(p.indexOf(': ')+2).split(' + '));
      if(configure(row,picks)!==n)return null;
    }else if(n!==title)return null;
    return {n,p:row.p,cat:row.cat,t:row.t,alc:row.alc,...(row.v===undefined?{}:{v:row.v})};
  }
  return {id,labels,rows,hydrate,configure,resolve};
}

export function chooseNyeCombo(menu,row,add){
  const dialog=document.createElement('dialog');
  dialog.className='nye-options';dialog.setAttribute('aria-label',row.n);
  dialog.style.cssText='position:fixed;inset:0;margin:auto;max-height:88vh;width:min(92vw,410px);padding:18px;background:#fbf5ea;color:#17121b;border:2px solid;border-radius:16px;box-shadow:5px 5px #17121b;font:600 16px system-ui;overscroll-behavior:contain';
  const form=document.createElement('form');dialog.appendChild(form);
  const title=document.createElement('strong');title.textContent=row.n;title.style.fontSize='21px';form.appendChild(title);
  const inputs=row.groups.map(([label,count,options,repeat])=>{
    const field=document.createElement('fieldset');field.style.cssText='border:0;padding:0;margin:16px 0 0';
    const legend=document.createElement('legend');legend.textContent=label+' · choose '+count+(repeat?' bottles':'');field.appendChild(legend);form.appendChild(field);
    return Array.from({length:count},(_,i)=>{
      const select=document.createElement('select');select.setAttribute('aria-label',label+' '+(i+1));select.required=true;
      select.style.cssText='font:500 16px system-ui;width:100%;background:white;color:#17121b;border:2px solid;padding:8px;border-radius:8px;margin:4px 0';
      select.add(new Option('Select '+(i+1),''));
      options.forEach(n=>select.add(new Option(n,n)));field.appendChild(select);return select;
    });
  });
  if(row.extra){const p=document.createElement('p');p.textContent='Includes '+row.extra;form.appendChild(p)}
  const error=document.createElement('p');error.setAttribute('role','alert');error.style.color='#ae2116';form.appendChild(error);
  for(const text of ['Cancel','Add combo']){
    const button=document.createElement('button');button.textContent=text;button.type=text==='Cancel'?'button':'submit';
    button.style.cssText='margin:12px 8px 0 0;padding:11px;border:2px solid;border-radius:8px;color:black;font:700 15px system-ui;background:'+(text==='Cancel'?'white':'#ff90e8');
    if(button.type==='button')button.onclick=()=>dialog.close();form.appendChild(button);
  }
  form.onchange=()=>{error.textContent=''};
  form.onsubmit=e=>{e.preventDefault();const n=menu.configure(row,inputs.map(group=>group.map(el=>el.value)));
    if(!n){error.textContent='Choose different starters and different cocktails or mocktails. Only mixers can repeat.';return}
    dialog.close();add(n);
  };
  dialog.onclose=()=>dialog.remove();document.body.appendChild(dialog);dialog.showModal();
  return dialog;
}
