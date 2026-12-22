import {validDate} from './model.mjs';
import {durationDisclosures} from './bond-duration.mjs';
import {MAX_HOLDINGS_AGE_DAYS} from './estimation-rules.mjs';

// Only use labelled fields. A performance benchmark is not a tracking mandate.
export function parseBondProfile(html,code,asOf){
 const text=String(html).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,'')
  .replace(/<[^>]*>|&nbsp;|\s/g,'').normalize('NFKC');
 if(!/^\d{6}$/.test(code)||!text.includes('基金代码'+code)||!validDate(asOf))return null;
 const type=text.match(/基金类型((?:债券型|指数型|QDII)[-—][\u4e00-\u9fa5]+?)(?=发行日期|成立日期|成立时间|业绩比较基准|跟踪标的)/)?.[1];
 const index=text.match(/跟踪标的([^◆]{1,80}?)(?=◆|投资目标|分红政策|投资理念|投资范围|基金管理人|风险收益特征|$)/)?.[1];
 const tracker=index&&/债|同业存单/.test(index)&&!index.includes('无跟踪')?index:null;
 const scope=text.match(/投资范围(.{1,3500}?)投资策略/)?.[1]??'';
 const pure=/不(?:参与|投资于?)股票(?:、权证)?(?:、|及|和|等权益类资产投资,也不投资于?)可转(?:换债券|债)/.test(scope)
  && !/可(?:参与|投资于?)[^。]{0,15}可转/.test(scope);
 const term=scope.match(/所指(?:的)?(中短期|短期|超短期)债券(?:资产)?(?:是指|为)[^。]{0,45}?不超过(\d+)(年|天)/);
 const tenor=term&&({超短期:'超短',短期:'短期',中短期:'中短'})[term[1]];
 if(!type&&!tracker&&!pure&&!tenor)return null;
 return {asOf,type,tracker,pure,tenor};
}

function termOf(text){
 const span=text.match(/(\d{1,2})(?:年)?[-至~—–](\d{1,2})年(?!定开|定期|持有|滚动|封闭)/);
 if(span){
  const a=Number(span[1]),b=Number(span[2]);
  if(a<b){
   if(b<=1)return '短期';
   if(b<=3)return '中短';
   if(a>=3&&b<=5)return '中期';
   if(a>=5&&b<=10)return '中长';
   if(a>=10)return '超长';
   return a+'–'+b+'年';
  }
 }
 const years=text.match(/(\d{1,2})年(?:期)?(?:国债|政金债|政策性金融债|国开债|利率债|信用债)/);
 if(years){
  const y=Number(years[1]);
  return y>10?'超长':y>5?'中长':y>3?'中期':y>1?'中短':'短期';
 }
 if(/超短(?:期)?(?:债|纯债|利率|信用)/.test(text))return '超短';
 if(/中短(?:期)?(?:债|纯债|利率|信用|政金)/.test(text))return '中短';
 if(/短期?(?:债|纯债|利率|信用|政金)/.test(text))return '短期';
 if(/超长(?:期)?(?:债|国债|利率|信用)/.test(text))return '超长';
 if(/中长期?(?:利率|信用|政金|国债)/.test(text))return '中长';
 if(/中期(?:利率|信用|政金|国债)/.test(text))return '中期';
 return '';
}
function kindOf(text){
 const rules=[
  [/美国国债|美债/,'美国国债'],[/美元信用债/,'美元信用债'],[/美元债/,'美元债'],[/海外债|全球债|亚洲债|境外债/,'海外债'],
  [/可转(?:换债券|债)/,'可转债'],[/同业存单/,'同业存单'],[/二永债|银行二级资本债及永续债/,'银行二永债'],
  [/二级资本债/,'二级资本债'],[/国开(?:行)?债|国家开发银行债/,'国开债'],[/政金债|政策性金融债/,'政金债'],
  [/(?<!中)国债/,'国债'],[/地方政府债/,'地方政府债'],[/利率债/,'利率债'],[/金融信用债|商业银行债/,'金融信用债'],
  [/信用债|企业债|公司债|产业债|城投债/,'信用债']
 ];
 return rules.find(([pattern])=>pattern.test(text))?.[1]??'';
}

function allocation(d){
 const c=d.categories;
 if(!c||!(c.total>0)||!Number.isFinite(c.total)||c.total>200||c.policy>c.financial)return null;
 const keys=['government','financial','corporate','commercialPaper','mtn','cd','convertible','other'];
 if(![...keys,'policy'].every(k=>Number.isFinite(c[k])&&c[k]>=0)
    ||Math.abs(keys.reduce((s,k)=>s+c[k],0)-c.total)>.15)return null;
 const share=v=>100*v/c.total;
 const bank=c.financial-c.policy;
 const shares={利率债:share(c.government+c.policy),信用债:share(bank+c.corporate+c.commercialPaper+c.mtn),
  同业存单:share(c.cd),可转债:share(c.convertible),其他:share(c.other)};
 return {shares,financial:share(bank)};
}

function category(current,prior){
 const {shares:s,financial}=current;
 if(s.可转债>=80)return '可转债';
 if(s.同业存单>=80)return '同业存单';
 if(financial>=80)return '金融信用债';
 for(const key of ['利率债','信用债']){
  const value=s[key],before=prior?.shares[key];
  // Smooth only small moves around a boundary. Never average a major switch.
  const score=Math.abs(before-value)<=5?(before+value)/2:value;
  if(score>=80)return key;
  if(score>=60)return '偏'+key;
 }
 return s.利率债+s.信用债>=80?'综合债':'';
}

function recentReports(holding,date){
 const periods=new Map();
 for(const d of Array.isArray(holding?.disclosures)?holding.disclosures:[]){
  if(d?.schema!==1||!validDate(d.asOf)||!validDate(d.publishedAt)||d.publishedAt<d.asOf||d.publishedAt>date
    ||Date.parse(date)-Date.parse(d.asOf)>MAX_HOLDINGS_AGE_DAYS*86400000)continue;
  if(!periods.has(d.asOf)||periods.get(d.asOf).publishedAt<=d.publishedAt)periods.set(d.asOf,d);
 }
 return [...periods.values()].sort((a,b)=>b.asOf.localeCompare(a.asOf)).slice(0,2);
}

export function classifyBond(name,holding,date){
 const text=String(name??'').normalize('NFKC').replace(/\s/g,'');
 const p=holding?.product;
 const product=validDate(p?.asOf)&&p.asOf<=date&&Date.parse(date)-Date.parse(p.asOf)<=MAX_HOLDINGS_AGE_DAYS*86400000?p:null;
 const [latest,previous]=recentReports(holding,date);
 const current=latest&&allocation(latest),prior=previous&&allocation(previous);
 const tracker=typeof product?.tracker==='string'?product.tracker:'';
 const indexTerm=termOf(tracker),nameTerm=termOf(text);
 const indexed=!!tracker||/指数|ETF/i.test(text);
 const tenor=indexTerm||product?.tenor||nameTerm||(/中短债/.test(product?.type)?'中短':'');
 const named=kindOf(tracker)||kindOf(text);
 const observed=current?category(current,prior):'';
 // A top holding can establish a lower bound, but is never scaled up to the portfolio.
 const hint=current&&observed==='利率债'&&!tenor&&!indexed&&Array.isArray(holding.rows)
  ?durationDisclosures({...holding,disclosures:[latest]})[0].durationHint:null;
 const ultra=hint&&hint.governmentWeight>=.8*latest.categories.total;
 const mixed=/混合二级|二级债基|混合债券型二级/.test(product?.type??text)?'二级债基':
  /混合一级|一级债基|混合债券型一级/.test(product?.type??text)?'一级债基':'';
 const stock=current&&latest.stockWeight>0,convertible=current&&current.shares.可转债>0;
 const pure=!stock&&!convertible&&(product?.pure||/纯债/.test(text));
 const strategy=mixed||(indexed?(/联接/.test(text)?'指数联接':'指数跟踪'):pure?'纯债基金':
  stock?(convertible?'持有权益资产及转债':'持有权益资产'):convertible?'持有转债':'');
 const special=/美国国债|美元|海外|二永|资本债|可转债|同业存单/.test(named);
 const kind=(indexed||special?named:'')||observed||named;
 let label='债券基金';
 if(mixed)label=mixed;
 else if(ultra&&!special)label='超长国债';
 else if(special||kind==='同业存单'||kind==='可转债')label=kind;
 else if(kind)label=tenor+kind;
 else if(tenor)label=(tenor==='短期'?'短':tenor)+(pure?'纯债':'债');
 else if(indexed)label='债券指数基金';
 else if(pure)label='纯债基金';
 const notes=[];
 if(tracker)notes.push('跟踪标的为'+tracker);
 if(ultra&&!special)notes.push('已披露超长特别国债占全部债券市值至少80%');
 else if(product?.tenor&&!indexTerm)notes.push('投资范围列明'+product.tenor+'债券');
 else if(!indexTerm&&nameTerm)notes.push('期限取自基金名称');
 else if(!indexTerm&&tenor)notes.push('期限参考基金类型');
 if(!tenor&&!mixed&&!special&&!ultra)notes.push('缺少明确的期限信息');
 if(!current)notes.push('暂无有效季报券种配置'+(!product?'，仅参考基金名称':''));
 else if(observed){
  const smoothed=prior&&observed!==category(current);
  if(observed==='金融信用债')notes.push('非政策性金融债占全部债券市值'+current.financial.toFixed(2)+'%');
  notes.push((smoothed?'按近两期平均占比':'按最新季报占比')+'归为'+observed);
 }else notes.push('季报未显示明确的主导券种');
 if(named&&kind===named&&!tracker&&!ultra&&named!==observed)notes.push('品种参考基金名称');
 return {label,strategy,notes,productDate:product?.asOf,productType:product?.type,
  ...(current?{shares:current.shares,total:latest.categories.total,asOf:latest.asOf,publishedAt:latest.publishedAt,
   previousAsOf:prior?previous.asOf:undefined,previousShares:prior?.shares}:{})};
}
