import {renderNotes} from './release-notes.mjs';

const info=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob('RELEASE_DATA_BASE64'),c=>c.charCodeAt(0))));
document.querySelector('#installed').textContent='当前版本 '+info.installed;
document.querySelector('#size').textContent=info.size;
document.querySelector('#hint').textContent=info.hint;
document.querySelector('article').innerHTML=renderNotes(info.notes);
