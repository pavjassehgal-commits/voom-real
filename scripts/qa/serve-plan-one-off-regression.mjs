/** Local synthetic browser regression only. No credentials, live APIs or app writes. */
import {createServer} from 'node:http';
import {planReconciliationDocument} from '../../tests/helpers/plan-one-off-reconciliation.mjs';

const html=planReconciliationDocument();
const server=createServer((request,response)=>{
  if(request.method!=='GET'){response.writeHead(405);response.end();return;}
  if(request.url!=='/'){response.writeHead(404);response.end();return;}
  response.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'"});
  response.end(html);
});
server.listen(0,'127.0.0.1',()=>console.log(`Open http://127.0.0.1:${server.address().port}/ in Chrome; the full Plan regression runs automatically. Stop with Ctrl+C.`));
