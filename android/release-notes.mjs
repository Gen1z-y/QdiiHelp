import MarkdownIt from 'markdown-it';

// GitHub release text is untrusted. Render formatting only, with no external
// resources, clickable URLs, raw HTML or Android interface.
export function renderNotes(source){
 const md=new MarkdownIt({html:false,linkify:false,breaks:true});
 md.renderer.rules.link_open=()=>'<span class="link">';
 md.renderer.rules.link_close=()=>'</span>';
 md.renderer.rules.image=(tokens,i)=>md.utils.escapeHtml(tokens[i].content);
 return md.render(source.replace(/^• /gm,'- '));
}
