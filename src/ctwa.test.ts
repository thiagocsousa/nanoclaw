import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

import { referralDeMensagem, temAlgumSinal } from './ctwa.js';

/**
 * A atribuição de origem (de qual anúncio/link veio a conversa) — ver o
 * cabeçalho de `src/ctwa.ts` para a medição que motivou isto.
 *
 * ⛔ O QUE ESTE TESTE EXISTE PARA PEGAR: um extrator que só olhe
 * `extendedTextMessage`. Clique em anúncio com imagem chega como
 * `imageMessage` com legenda, e um teste que alimente só o caminho de texto
 * passa verde enquanto o caminho da mídia descarta atribuição em silêncio. É a
 * mesma forma do defeito do áudio/PDF em `conteudoDaMensagem`, e a mesma forma
 * do `FORA_DO_EXPEDIENTE_FOLDERS`: teste que exercita o caminho que funciona.
 */
// ⛔ Número INVENTADO. Este arquivo é versionado e o repositório é PÚBLICO:
// telefone de paciente não entra em código, nem em teste, nem em commit.
const JID = '5500000000000@s.whatsapp.net';

function msg(message: unknown) {
  return {
    key: { id: 'ABC123', remoteJid: JID, fromMe: false },
    messageTimestamp: 1765000000,
    message,
  } as never;
}

const AD = {
  title: 'Avaliação oftalmológica',
  body: 'Agende sua consulta',
  sourceType: 'ad',
  sourceId: '120210000000000000',
  sourceUrl: 'https://fb.me/abc',
  ctwaClid: 'clid-xyz',
  sourceApp: 'instagram',
};

describe('referralDeMensagem', () => {
  it('extrai o anúncio quando o contexto vem no texto', () => {
    const r = referralDeMensagem(
      msg({
        extendedTextMessage: {
          text: 'Olá! Posso ter mais informações sobre isso?',
          contextInfo: { externalAdReply: AD },
        },
      }),
      JID,
    );
    expect(r?.source_id).toBe('120210000000000000');
    expect(r?.source_app).toBe('instagram');
    expect(r?.portador).toBe('extendedTextMessage');
    expect(r?.text).toBe('Olá! Posso ter mais informações sobre isso?');
    expect(temAlgumSinal(r!)).toBe(true);
  });

  // ⛔ O caso que o extrator ingênuo perde.
  it('extrai o anúncio quando o contexto vem na IMAGEM', () => {
    const r = referralDeMensagem(
      msg({
        imageMessage: {
          caption: 'Quero marcar',
          contextInfo: { externalAdReply: AD },
        },
      }),
      JID,
    );
    expect(r?.source_id).toBe('120210000000000000');
    expect(r?.portador).toBe('imageMessage');
    expect(r?.text).toBe('Quero marcar');
  });

  it('extrai o anúncio quando o contexto vem no VÍDEO e no DOCUMENTO', () => {
    for (const campo of ['videoMessage', 'documentMessage']) {
      const r = referralDeMensagem(
        msg({ [campo]: { contextInfo: { externalAdReply: AD } } }),
        JID,
      );
      expect(r?.portador, campo).toBe(campo);
      expect(r?.ctwa_clid, campo).toBe('clid-xyz');
    }
  });

  it('atravessa o invólucro de mensagem efêmera', () => {
    const r = referralDeMensagem(
      msg({
        ephemeralMessage: {
          message: {
            extendedTextMessage: {
              text: 'oi',
              contextInfo: { externalAdReply: AD },
            },
          },
        },
      }),
      JID,
    );
    expect(r?.source_id).toBe('120210000000000000');
  });

  it('pega UTM de link, sem anúncio nenhum', () => {
    const r = referralDeMensagem(
      msg({
        extendedTextMessage: {
          text: 'oi',
          contextInfo: {
            utm: { utmSource: 'bio_instagram', utmCampaign: 'dez' },
          },
        },
      }),
      JID,
    );
    expect(r?.utm_source).toBe('bio_instagram');
    expect(r?.utm_campaign).toBe('dez');
    expect(r?.source_id).toBeUndefined();
    expect(temAlgumSinal(r!)).toBe(true);
  });

  it('pega o ponto de entrada quando não há anúncio nem UTM', () => {
    const r = referralDeMensagem(
      msg({
        extendedTextMessage: {
          text: 'oi',
          contextInfo: {
            entryPointConversionSource: 'deeplink',
            entryPointConversionApp: 'instagram',
            entryPointConversionExternalMedium: 'profile',
          },
        },
      }),
      JID,
    );
    expect(r?.entry_source).toBe('deeplink');
    expect(r?.entry_external_medium).toBe('profile');
    expect(temAlgumSinal(r!)).toBe(true);
  });

  // A diferença entre "ninguém clicou em anúncio" e "a captura nasceu inerte".
  it('devolve objeto SEM sinal quando o contexto vem vazio', () => {
    const r = referralDeMensagem(
      msg({
        extendedTextMessage: {
          text: 'Bom dia',
          contextInfo: { stanzaId: 'x', participant: 'y' },
        },
      }),
      JID,
    );
    expect(r).not.toBeNull();
    expect(temAlgumSinal(r!)).toBe(false);
  });

  it('devolve null quando não há contextInfo algum', () => {
    expect(
      referralDeMensagem(msg({ conversation: 'Bom dia' }), JID),
    ).toBeNull();
  });

  it('prefere o portador que traz atribuição, não o primeiro', () => {
    const r = referralDeMensagem(
      msg({
        // Uma citação comum vem primeiro e tem contextInfo SEM atribuição.
        documentMessage: { contextInfo: { stanzaId: 'citação' } },
        imageMessage: { caption: 'c', contextInfo: { externalAdReply: AD } },
      }),
      JID,
    );
    expect(r?.portador).toBe('imageMessage');
    expect(r?.source_id).toBe('120210000000000000');
  });
});

/**
 * ⛔ `ad_referrals.jsonl` NÃO pode passar por `appendGroupJsonl`, porque
 * aquele caminho chama `rotateJsonl`, que poda tudo acima de
 * política de `rotacao-jsonl.ts` — e um arquivo sem entrada própria cai no
 * padrão de 48 horas. Atribuição serve para comparar coorte ao longo de meses:
 * podar em 48h apagaria exatamente o produto, e calado.
 */
describe('o arquivo de origem não entra na poda padrão', () => {
  const fonte = fs.readFileSync(
    path.join(import.meta.dirname, 'channels/whatsapp.ts'),
    'utf-8',
  );

  it('ad_referrals.jsonl nunca é passado a appendGroupJsonl', () => {
    const chamadas =
      fonte.match(/appendGroupJsonl\([^)]*\)/g)?.join('\n') ?? '';
    expect(chamadas).not.toContain('ad_referrals');
  });

  // ⛔ O limiar de `logger.ts` é `info` e `LOG_LEVEL` está COMENTADO no `.env`
  // da VM: `logger.debug` não sai em produção. A prova de vida da captura
  // ("chegou contextInfo mas sem atribuição") nasceu `debug` e, por isso,
  // nasceu inerte — o instrumento que existia para provar que a captura
  // funciona não apareceria. Mesma pegadinha do `DEBUG_JID` e do
  // `FORA_DO_EXPEDIENTE_FOLDERS`.
  it('o diagnóstico da captura não usa logger.debug', () => {
    const corpo = fonte.slice(
      fonte.indexOf('private async captureAdReferrals'),
      fonte.indexOf('private ctwaSemSinal'),
    );
    expect(corpo).toContain('temAlgumSinal');
    expect(corpo).not.toContain('logger.debug');
  });

  it('o escritor do referral não chama rotateJsonl', () => {
    const corpo = fonte.slice(
      fonte.indexOf('private appendReferralJsonl'),
      fonte.indexOf('private async captureSlaTimeline'),
    );
    expect(corpo).toContain('ad_referrals.jsonl');
    expect(corpo).not.toContain('rotateJsonl');
  });
});
