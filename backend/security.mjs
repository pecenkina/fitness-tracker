import {rateLimit} from 'express-rate-limit';
import nodemailer from 'nodemailer';

export function limiter(limit, keyGenerator) {
  return rateLimit({windowMs: 15 * 60_000, limit, keyGenerator,
    standardHeaders: 'draft-7', legacyHeaders: false,
    message: {error: 'Слишком много запросов. Попробуйте через 15 минут.'}});
}

export const publicOrigin = process.env.PUBLIC_ORIGIN;
const smtp = process.env.SMTP_URL;
export const mailEnabled = Boolean(smtp && process.env.MAIL_FROM);
if (publicOrigin && (new URL(publicOrigin).origin !== publicOrigin ||
    new URL(publicOrigin).protocol !== 'https:')) {
  throw Error('Для сетевого журнала укажите PUBLIC_ORIGIN (HTTPS без пути).');
}
const localHosts = new Set(['127.0.0.1','localhost','[::1]']);
export function protectJournal(app,host) {
  if (!['127.0.0.1','::1'].includes(host)) throw Error('Журнал должен слушать loopback. Для сети используйте HTTPS-прокси.');
  if (publicOrigin) app.set('trust proxy','loopback');
  app.use((req,res,next)=>{
    const allowed = publicOrigin
      ? req.secure && req.get('host') === new URL(publicOrigin).host
      : localHosts.has(req.hostname);
    if (!allowed) return res.status(403).json({error:'Используйте настроенный адрес журнала.'});
    const origin=req.get('Origin');
    if (origin !== undefined && origin !== (publicOrigin || 'http://'+req.get('host'))) return res.sendStatus(403);
    if (!['GET','HEAD','OPTIONS'].includes(req.method)) {
      const site = req.get('Sec-Fetch-Site');
      if (site === 'cross-site' || site === 'same-site') return res.sendStatus(403);
      // API clients without Origin must use a header that browser forms cannot set.
      if (!origin && !req.get('X-Forma-Account') && !req.is('application/json')) return res.sendStatus(403);
    }
    next();
  });
}
if (smtp && !['smtp:','smtps:'].includes(new URL(smtp).protocol)) throw Error('Укажите URL SMTP-сервера.');
const transport = mailEnabled ? nodemailer.createTransport({url:smtp,requireTLS:true}) : null;
export async function sendCode(email,code) {
  await transport.sendMail({from:process.env.MAIL_FROM,to:{address:email,name:''},
    subject:'Подтверждение адреса в FORMA',text:'Код для FORMA: '+code+'\nДействует 15 минут. Введите его только в своём браузере.'});
}
