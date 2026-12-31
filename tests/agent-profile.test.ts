import { expect, it } from 'vitest';
import { compactReply } from '../scripts/agent-replies';
it('keeps validation issues, images and revision while trimming GLB lists', () => {
  const data = {ok:true, revision:3, result:{valid:false,numErrors:1,issues:['bad'],meshes:[1,2]}};
  const reply = {content:[{type:'text' as const,text:JSON.stringify(data)}, {type:'image' as const,mimeType:'image/png',data:'abc'}]};
  const result = compactReply('validate_glb_file', reply);
  if(result.content[0].type !== 'text') throw Error();
  expect(JSON.parse(String(result.content[0].text))).toEqual({ok:true,revision:3,result:{valid:false,numErrors:1,issues:['bad']}});
  expect(result.content[1]).toEqual(reply.content[1]);
  expect(compactReply('other',reply)).toBe(reply);
  expect(compactReply('validate_glb_file',{...reply,isError:true}).content).toBe(reply.content);
});
