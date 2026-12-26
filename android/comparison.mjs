import {buildComparison,configureHistoryStorage,fetchHistory} from '../lib/history.mjs';

// The chart never writes public source history into the position ledger.
export function comparisonHistory(state,cache){
 const histories=new Map();
 configureHistoryStorage({
  read:code=>histories.get(code),
  write(code,value){
   histories.set(code,value);
   cache.save(code,JSON.stringify(value));
  }
 });
 function read(code){
  if(histories.has(code))return histories.get(code);
  const meta=state.comparison?.[code]??{};
  const older=(meta.older??[]).map(([date,value,dailyReturn,cumulativeNav,adjustment])=>({date,value,dailyReturn,cumulativeNav,adjustment}));
  const rows=new Map(older.map(r=>[r.date,r]));
  for(const r of state.history[code]??[])rows.set(r.date,r);
  const cached=JSON.parse(cache.read(code)??'null');
  const newer=cached?.historyComplete&&(!meta.historyComplete||cached.fetchedAt>meta.fetchedAt);
  if(newer)for(const r of cached.rows)rows.set(r.date,r);
  const source=newer?cached:meta;
  const h={schema:2,code,rows:[...rows.values()].sort((a,b)=>b.date.localeCompare(a.date)),
   historyComplete:source.historyComplete,fetchedAt:source.fetchedAt??state.exportedAt,stale:source.stale};
  histories.set(code,h);
  return h;
 }
 return {
  draw(funds,days,now){
   const series=funds.map(({name,code})=>({...read(code),name}));
   return buildComparison(series,days,now);
  },
  async refresh(funds,progress){
   const queue=[...funds],failed=[];
   async function next(){
    while(queue.length){
     const {code}=queue.shift();
     read(code);
     try{
      const h=await fetchHistory(code,'mobile',{force:true});
      if(h.stale)failed.push(code);
     }catch{failed.push(code);}
     progress(code);
    }
   }
   await Promise.all([next(),next()]);
   return failed;
  }
 };
}
