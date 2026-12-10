import type {Catalog,CatalogPage,Layer} from './dine-catalog';

export const MERGED_MENU_ID='merged-menu';
const root='/seafood-stock-map/catalog/';
const photoSource=root+'menu-landscape-photos.png';
const background=root+'menu-landscape-background.png';
type Placement=[number,number,number,number,number,number,number]; // photo x/y/w/h, caption x/y/w
const placements:Placement[]=[
 [164,66,180,114,166,181,173],[363,69,176,112,360,181,180],[557,69,187,112,556,181,188],
 [162,219,184,100,160,319,185],[361,221,180,96,360,319,182],[556,222,190,96,556,319,188],
 [160,354,185,96,161,451,187],[359,357,181,93,360,451,181],[556,358,189,93,556,451,189],
 [160,485,185,73,161,558,187],[359,484,181,74,360,558,181],[555,483,190,75,556,558,189],
 [167,592,237,78,166,671,238],[473,593,238,78,473,671,237],
 [165,708,239,72,170,781,236],[470,708,242,72,472,781,240],
 [169,814,235,77,174,891,231],[470,813,244,78,473,891,240],
 [931,64,225,101,944,165,210],[1210,65,228,101,1211,165,225],
 [931,196,225,82,943,279,211],[1210,195,228,83,1213,279,223],
 [911,318,181,97,910,415,181],[1111,320,179,95,1112,415,178],[1317,320,183,95,1317,415,182],
 [938,449,225,81,939,530,224],[1212,448,228,82,1212,530,229],
 [914,565,180,85,913,650,180],[1112,565,180,85,1113,650,177],[1317,566,182,84,1317,650,182],
 [914,684,180,78,913,762,179],[1113,683,181,79,1113,762,177],[1317,684,183,78,1317,762,183],
 [887,797,199,88,889,885,196],[1093,798,204,87,1096,885,199],[1305,797,207,88,1305,885,203],
];
const common={rotation:0,opacity:1,hidden:false};
const txt=(id:string,text:string,x:number,y:number,width:number,size:number,color='#082d47'):Layer=>({id,type:'text',text,x,y,width,height:size*1.5,fontSize:size,fontFamily:'serif',bold:true,color,fitText:true,...common});
const rect=(id:string,x:number,y:number,width:number,height:number):Layer=>({id,type:'rect',x,y,width,height,color:'#fff1d8',...common});

/** Build once from the original two pages, keeping every existing name and price. */
export function mergedMenuPage(pages:CatalogPage[]):CatalogPage{
 const layers:Layer[]=[{id:'merged-background',type:'image',src:background,x:0,y:0,width:1536,height:1024,...common}];
 layers.push(txt('merged-brand','安星水產',421,1,225,43,'#ffffff'),txt('merged-branch','泰山旗艦店',697,11,205,29,'#ffffff'),txt('merged-title','餐點菜單',958,1,237,42,'#ffffff'));
 layers.push({id:'merged-header-gold',type:'rect',x:664,y:12,width:3,height:36,color:'#d8af52',...common});
 const groups:[string,number,number][]=[['海鮮粥',29,112],['鮮味湯品',29,255],['鹽烤鮮魚',29,432],['烤蝦',29,620],['肉類',29,729],['生魚片',29,838],['川燙類',783,132],['清蒸料理',782,351],['熱炒類',784,478],['鮮活料理',783,599],['泰國蝦',783,831]];
 groups.forEach(([name,x,y],i)=>layers.push(txt('merged-group-'+i,name,x,y,145,30)));
 const dishes=pages.filter(p=>p.id==='page-1'||p.id==='page-2').flatMap(p=>p.layers.filter(l=>l.id.endsWith('-name')).map(name=>({page:p,name,price:p.layers.find(l=>l.id===name.id.replace(/-name$/,'-price')),photo:p.layers.find(l=>l.id===name.id.replace(/-name$/,'-image'))})));
 dishes.forEach(({page,name,price,photo},i)=>{
  const placement=placements[i];if(!placement)return;
  const [x,y,width,height,cx,cy,cw]=placement,id='merged-dish-'+(i+1),amount=price?.text??'';
  const customPhoto=photo?.src!==page.original&&photo?.src;
  layers.push({id:id+'-image',type:'image',src:customPhoto?photo.src:photoSource,x,y,width,height,crop:customPhoto?photo.crop:[x,y,width,height],imageWidth:customPhoto?photo.imageWidth:1536,imageHeight:customPhoto?photo.imageHeight:1024,...common});
  layers.push(rect(id+'-caption',cx,cy,cw,27));
  const priceWidth=amount.length>6?cw*.64:amount.length>4?cw*.5:48;
  layers.push(txt(id+'-name',name.text??'',cx+7,cy+3,cw-priceWidth-15,14),txt(id+'-price',amount,cx+cw-priceWidth,cy+3,priceWidth-5,14));
 });
 layers.push(rect('merged-steam-box',771,657,131,49),txt('merged-steam','活體可代客清蒸\n料理費 $80',780,660,115,13));
 layers.push(rect('merged-pepper-box',771,714,131,49),txt('merged-pepper','紅蟳・沙公・麵包蟹\n胡椒料理費＋$150',777,717,119,12));
 layers.push(txt('merged-note-title','點餐小提醒',194,932,182,25,'#ffffff'));
 layers.push(txt('merged-note','活體依當日LINE群報價｜鮭魚生魚片不定時供應｜泰國蝦為料理費，蝦本身另計。',421,936,965,20));
 layers.push(txt('merged-address','新北市泰山區文程路23號1樓（全聯隔壁）',331,980,559,22),txt('merged-phone','預約取餐 02-29097057',945,980,439,24));
 return {id:MERGED_MENU_ID,title:'橫式完整菜單',original:photoSource,mode:'layers',background:'#f1dbc0',layers};
}

export function publicCatalog(catalog:Catalog):Catalog{
 const merged=catalog.pages.find(p=>p.id===MERGED_MENU_ID);
 return {...catalog,pages:merged?[merged]:catalog.pages.filter(p=>p.id==='page-1'||p.id==='page-2')};
}
