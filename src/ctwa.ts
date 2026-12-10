/**
 * De onde a conversa veio: atribuição de anúncio e de link (Click-to-WhatsApp).
 *
 * ⛔ POR QUE ISTO EXISTE. Medido em 10/12/2026 nas 291 DMs do número do
 * atendimento desde 01/10: 114 pessoas (39% de TODO o volume) abriram com
 * "Olá! Posso ter mais informações sobre isso?", que é o texto que a Meta
 * pré-preenche no botão "Enviar mensagem" de post e de anúncio. Dessas 114,
 * 3% agendaram — contra 40%–60% de quem digita a própria saudação. Ou seja: o
 * maior canal de entrada da clínica é também o que menos converte, e não havia
 * como saber QUAL post ou QUAL anúncio, porque a frase pré-preenchida é a
 * mesma para Instagram orgânico, Instagram pago e Facebook.
 *
 * A informação boa sempre chegou e era jogada fora: `contextInfo` não aparecia
 * em nenhum lugar de `src/`, e o INSERT de `storeMessage` grava 11 colunas,
 * nenhuma de atribuição.
 *
 * ⚠️ CAPTURA TUDO DE PROPÓSITO, e isto não é preguiça de recortar. O
 * `ContextInfo` do protocolo tem pelo menos quatro famílias de atribuição
 * (`externalAdReply`, `entryPointConversion*`, `utm`, `ctwaSignals`) e não há
 * como saber de fora QUAL delas o tráfego desta clínica carrega — depende de o
 * clique ter vindo de anúncio pago, de post orgânico, de link `wa.me` ou do
 * perfil. Escolher um campo agora é apostar; gravar os quatro transforma a
 * dúvida em medição na primeira semana de dado.
 *
 * ⚠️ E PODE VIR VAZIO. Os campos existem no proto do baileys
 * (`WAProto/index.d.ts`), o que NÃO prova que o baileys os popule nesta
 * configuração de socket. Por isso `temAlgumSinal` distingue os dois casos no
 * log: "chegou contextInfo mas sem atribuição" é diferente de "não chegou
 * contextInfo", e só o segundo significa que a captura nasceu inerte. É a
 * terceira vez que uma trava passa verde por medir configuração em vez de
 * funcionamento (ver `FORA_DO_EXPEDIENTE_FOLDERS` em `expediente.ts`).
 *
 * ⛔ FUNÇÃO PURA, sem socket e sem disco, para que o teste exercite os
 * portadores de verdade. Um `contextInfo` pode vir pendurado em
 * `extendedTextMessage` E em `imageMessage`/`videoMessage` — clique em anúncio
 * com imagem chega como mídia com legenda. Um teste que alimente só
 * `extendedTextMessage` passa enquanto o caminho da mídia descarta atribuição
 * em silêncio: é a mesma forma do defeito do áudio/PDF descrito em
 * `conteudoDaMensagem`.
 */
import {
  normalizeMessageContent,
  type WAMessage,
} from '@whiskeysockets/baileys';

/** O que sobrevive de uma mensagem para fins de atribuição. */
export interface ReferralDeAnuncio {
  /** `key.id` — discriminador de duplicata, igual ao SLA. */
  id: string;
  jid: string;
  phone: string;
  timestamp: string;
  /** Primeiros caracteres do texto, para casar com a frase pré-preenchida. */
  text: string;
  /** Em qual campo da mensagem o `contextInfo` estava (diagnóstico). */
  portador: string;
  // --- externalAdReply: nível de anúncio ---
  source_type?: string;
  source_id?: string;
  source_url?: string;
  ctwa_clid?: string;
  ad_ref?: string;
  source_app?: string;
  ad_title?: string;
  ad_body?: string;
  // --- entryPointConversion: ponto de entrada, inclusive sem anúncio ---
  entry_source?: string;
  entry_app?: string;
  entry_external_source?: string;
  entry_external_medium?: string;
  conversion_source?: string;
  // --- utm: o que o link carregava ---
  utm_source?: string;
  utm_campaign?: string;
  /** Presente quando o clique veio de anúncio; opaco, guardado cru. */
  ctwa_signals?: string;
}

/** Só o que tem valor; `undefined` não vai para o JSON. */
function texto(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t ? t : undefined;
}

/**
 * Todo `contextInfo` pendurado em qualquer campo da mensagem, com o nome do
 * campo.
 *
 * ⚠️ Varredura genérica, NÃO lista de tipos. Enumerar
 * `extendedTextMessage | imageMessage | videoMessage` é o jeito de esquecer o
 * próximo portador — e já esqueceríamos `documentMessage`, que é como chega
 * clique em anúncio com PDF.
 */
function portadoresDeContexto(
  normalizado: Record<string, unknown>,
): Array<{ campo: string; ctx: Record<string, unknown> }> {
  const achados: Array<{ campo: string; ctx: Record<string, unknown> }> = [];
  for (const [campo, valor] of Object.entries(normalizado)) {
    if (!valor || typeof valor !== 'object') continue;
    const ctx = (valor as { contextInfo?: unknown }).contextInfo;
    if (ctx && typeof ctx === 'object') {
      achados.push({ campo, ctx: ctx as Record<string, unknown> });
    }
  }
  return achados;
}

/** Algum campo de atribuição foi preenchido? Ver o aviso no topo do arquivo. */
export function temAlgumSinal(r: ReferralDeAnuncio): boolean {
  const { id, jid, phone, timestamp, text, portador, ...sinais } = r;
  void id;
  void jid;
  void phone;
  void timestamp;
  void text;
  void portador;
  return Object.values(sinais).some((v) => v !== undefined);
}

/**
 * A atribuição desta mensagem, ou `null` se ela não traz `contextInfo` algum.
 *
 * Devolve objeto mesmo quando o `contextInfo` vem sem campo de atribuição: é
 * o que permite distinguir "o baileys não popula" de "ninguém clicou em
 * anúncio". Quem decide gravar é o chamador, com `temAlgumSinal`.
 */
export function referralDeMensagem(
  msg: WAMessage,
  chatJid: string,
): ReferralDeAnuncio | null {
  if (!msg.message) return null;
  const normalizado = normalizeMessageContent(msg.message) as
    | Record<string, unknown>
    | undefined;
  if (!normalizado) return null;

  const portadores = portadoresDeContexto(normalizado);
  if (!portadores.length) return null;

  // O primeiro portador que traga QUALQUER atribuição ganha; se nenhum trouxer,
  // fica o primeiro, para o diagnóstico de "chegou contexto e veio vazio".
  const escolhido =
    portadores.find(({ ctx }) =>
      [
        'externalAdReply',
        'utm',
        'entryPointConversionSource',
        'ctwaSignals',
      ].some((k) => ctx[k]),
    ) ?? portadores[0];

  const ctx = escolhido.ctx;
  const ad = (ctx.externalAdReply ?? {}) as Record<string, unknown>;
  const utm = (ctx.utm ?? {}) as Record<string, unknown>;

  const corpo =
    texto((normalizado as { conversation?: unknown }).conversation) ??
    texto(
      (normalizado.extendedTextMessage as { text?: unknown } | undefined)?.text,
    ) ??
    texto(
      (normalizado.imageMessage as { caption?: unknown } | undefined)?.caption,
    ) ??
    texto(
      (normalizado.videoMessage as { caption?: unknown } | undefined)?.caption,
    ) ??
    '';

  return {
    id: msg.key.id || '',
    jid: chatJid,
    phone: chatJid.split('@')[0],
    timestamp: new Date(Number(msg.messageTimestamp) * 1000).toISOString(),
    // Recorte curto: aqui o texto serve para casar a frase pré-preenchida, e o
    // conteúdo completo da conversa já vive no SLA.
    text: (corpo || '').slice(0, 120),
    portador: escolhido.campo,
    source_type: texto(ad.sourceType),
    source_id: texto(ad.sourceId),
    source_url: texto(ad.sourceUrl),
    ctwa_clid: texto(ad.ctwaClid),
    ad_ref: texto(ad.ref),
    source_app: texto(ad.sourceApp),
    ad_title: texto(ad.title),
    ad_body: texto(ad.body),
    entry_source: texto(ctx.entryPointConversionSource),
    entry_app: texto(ctx.entryPointConversionApp),
    entry_external_source: texto(ctx.entryPointConversionExternalSource),
    entry_external_medium: texto(ctx.entryPointConversionExternalMedium),
    conversion_source: texto(ctx.conversionSource),
    utm_source: texto(utm.utmSource),
    utm_campaign: texto(utm.utmCampaign),
    ctwa_signals: texto(ctx.ctwaSignals),
  };
}
