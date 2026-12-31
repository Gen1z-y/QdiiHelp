import {test} from 'node:test';
import assert from 'node:assert/strict';
import {renderNotes} from '../release-notes.mjs';

test('更新日志保留标题、列表层级、强调、引用、代码和表格',()=>{
 const text='## 净值更新\n\n- **锁屏**提醒\n  - 子项\n\n1. 打开设置\n\n> 说明\n\n`1.1.11`\n\n|版本|状态|\n|---|---|\n|新版|可用|';
 const html=renderNotes(text);
 for(const tag of ['h2','ul','li','ol','blockquote','code','strong','table'])assert.ok(html.includes('<'+tag+'>'));
 assert.equal(html.match(/<ul>/g).length,2);
 assert.match(renderNotes('• 旧缓存'),/<li>旧缓存/);
});

test('远程正文不执行 HTML、加载图片或跳转链接',()=>{
 const html=renderNotes('<script>alert(1)</script>\n\n![图](https://example.com/pic) [链接](https://example.com) [x](javascript:alert(1))');
 assert.doesNotMatch(html,/<(?:img|script|iframe|a)\b|href=|src=/i);
 assert.match(html,/链接/);
});
