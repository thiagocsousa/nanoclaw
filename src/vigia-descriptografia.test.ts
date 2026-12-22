import { describe, it, expect } from 'vitest';

import {
  VigiaDeDescriptografia,
  avisoDeSessaoQuebrada,
  contaParaVigia,
  textoDaSessaoQuebrada,
} from './vigia-descriptografia.js';

const T0 = 1_762_500_000_000; // instante arbitrário, só precisa ser estável

describe('contaParaVigia', () => {
  it('conversa de gente conta', () => {
    expect(contaParaVigia('558699635479@s.whatsapp.net')).toBe(true);
    expect(contaParaVigia('130520398753941@lid')).toBe(true);
    expect(contaParaVigia('120363287717747603@g.us')).toBe(true);
  });

  it('status e newsletter não contam', () => {
    // Entregam evento sem conteúdo por desenho — não são mensagem perdida.
    expect(contaParaVigia('status@broadcast')).toBe(false);
    expect(contaParaVigia('120363154081218773@newsletter')).toBe(false);
    expect(contaParaVigia('')).toBe(false);
  });
});

describe('VigiaDeDescriptografia', () => {
  it('falha sem versão legível vira aviso depois da graça', () => {
    const v = new VigiaDeDescriptografia(60_000);
    v.falhou('A1', '558699635479@s.whatsapp.net', T0);

    expect(v.expirados(T0 + 59_999)).toEqual([]);
    expect(v.expirados(T0 + 60_000)).toEqual([
      { id: 'A1', jid: '558699635479@s.whatsapp.net', esperaMs: 60_000 },
    ]);
  });

  it('recuperada na retentativa não avisa', () => {
    // 262 dos 604 ids medidos em 07/11 se recuperaram assim. Avisar na
    // primeira falha erraria em 43% dos casos.
    const v = new VigiaDeDescriptografia(60_000);
    v.falhou('A1', '558699635479@s.whatsapp.net', T0);
    expect(v.chegou('A1')).toBe(true);
    expect(v.expirados(T0 + 600_000)).toEqual([]);
  });

  it('retentativa repetida não adia o aviso', () => {
    // O baileys repete o mesmo id 8 a 12 vezes. Se cada repetição renovasse o
    // prazo, a mensagem que ele repete sem parar nunca venceria.
    const v = new VigiaDeDescriptografia(60_000);
    v.falhou('A1', '558699635479@s.whatsapp.net', T0);
    for (let i = 1; i <= 12; i++) {
      v.falhou('A1', '558699635479@s.whatsapp.net', T0 + i * 10_000);
    }
    const fora = v.expirados(T0 + 60_000);
    expect(fora).toHaveLength(1);
    expect(fora[0].esperaMs).toBe(60_000);
  });

  it('avisa uma vez só', () => {
    const v = new VigiaDeDescriptografia(60_000);
    v.falhou('A1', '558699635479@s.whatsapp.net', T0);
    expect(v.expirados(T0 + 60_000)).toHaveLength(1);
    expect(v.expirados(T0 + 120_000)).toEqual([]);
  });

  it('chegada de id que nunca falhou não é recuperação', () => {
    const v = new VigiaDeDescriptografia(60_000);
    expect(v.chegou('nunca-falhou')).toBe(false);
    expect(v.chegou('')).toBe(false);
  });

  it('status não entra na lista nem com id válido', () => {
    const v = new VigiaDeDescriptografia(60_000);
    v.falhou('A1', 'status@broadcast', T0);
    v.falhou('A2', '120363154081218773@newsletter', T0);
    expect(v.aguardando).toBe(0);
    expect(v.expirados(T0 + 600_000)).toEqual([]);
  });

  it('evento sem id é ignorado', () => {
    const v = new VigiaDeDescriptografia(60_000);
    v.falhou('', '558699635479@s.whatsapp.net', T0);
    expect(v.aguardando).toBe(0);
  });

  it('não cresce além do teto, descartando o mais antigo', () => {
    const v = new VigiaDeDescriptografia(60_000, 3);
    for (let i = 1; i <= 5; i++) {
      v.falhou(`A${i}`, '558699635479@s.whatsapp.net', T0 + i);
    }
    expect(v.aguardando).toBe(3);
    const ids = v.expirados(T0 + 600_000).map((p) => p.id);
    expect(ids).toEqual(['A3', 'A4', 'A5']);
  });

  it('não depende da ordem de inserção ser cronológica', () => {
    // `Date.now()` anda para trás (ajuste de relógio na VM). Se a varredura
    // parasse no primeiro não-vencido, a falha antiga atrás de uma recente
    // ficaria presa para sempre.
    const v = new VigiaDeDescriptografia(60_000);
    v.falhou('RECENTE', '558699635479@s.whatsapp.net', T0 + 100_000);
    v.falhou('ANTIGA', '558681142212@s.whatsapp.net', T0);

    const fora = v.expirados(T0 + 60_000);
    expect(fora.map((p) => p.id)).toEqual(['ANTIGA']);
    expect(v.aguardando).toBe(1);
  });

  it('cada instância é independente (principal e atendimento)', () => {
    const principal = new VigiaDeDescriptografia(60_000);
    const atendimento = new VigiaDeDescriptografia(60_000);
    principal.falhou('A1', '558699635479@s.whatsapp.net', T0);
    expect(atendimento.chegou('A1')).toBe(false);
    expect(atendimento.aguardando).toBe(0);
    expect(principal.aguardando).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// O PLACAR e o alarme de sessão quebrada, acrescentados em 21/12/2026 depois
// de um apagão de dez dias que esta classe mediu e ninguém leu.
// ---------------------------------------------------------------------------

describe('placar de entrada', () => {
  const T = 1_800_000_000_000;

  it('conta legível e perdida na janela', () => {
    const v = new VigiaDeDescriptografia(60_000, 5_000, 30 * 60_000);
    v.chegou('a', T);
    v.chegou('b', T);
    v.falhou('x', '55@s.whatsapp.net', T);
    expect(v.placar(T)).toMatchObject({ legiveis: 2, perdidas: 0 });
    // só vira perda DEPOIS da janela de graça, pelo caminho de sempre
    v.expirados(T + 61_000);
    expect(v.placar(T + 61_000)).toMatchObject({ legiveis: 2, perdidas: 1 });
  });

  it('a mensagem que se recupera não conta como perda', () => {
    const v = new VigiaDeDescriptografia(60_000, 5_000, 30 * 60_000);
    v.falhou('x', '55@s.whatsapp.net', T);
    v.chegou('x', T + 1_000);
    v.expirados(T + 61_000);
    expect(v.placar(T + 61_000)).toMatchObject({ legiveis: 1, perdidas: 0 });
  });

  it('esquece o que saiu da janela', () => {
    const v = new VigiaDeDescriptografia(60_000, 5_000, 30 * 60_000);
    v.chegou('a', T);
    expect(v.placar(T + 29 * 60_000).legiveis).toBe(1);
    expect(v.placar(T + 31 * 60_000).legiveis).toBe(0);
  });

  it('não cresce sem limite: baldes de um minuto', () => {
    const v = new VigiaDeDescriptografia(60_000, 5_000, 30 * 60_000);
    for (let i = 0; i < 20_000; i++) v.chegou(`id${i}`, T + i * 100);
    // 20 mil eventos ao longo de ~33 min; a janela de 30 min corta os primeiros
    const p = v.placar(T + 20_000 * 100);
    expect(p.legiveis).toBeGreaterThan(0);
    expect(p.legiveis).toBeLessThan(20_000);
  });
});

describe('avisoDeSessaoQuebrada', () => {
  const T = 1_800_000_000_000;
  const quebrada = { legiveis: 0, perdidas: 9, janelaMin: 30 };

  it('toca quando chegou e nada abriu', () => {
    expect(avisoDeSessaoQuebrada({ agora: T, placar: quebrada })).toEqual(
      quebrada,
    );
  });

  it('NÃO toca com clínica parada — nada chega, nada se perde', () => {
    const parada = { legiveis: 0, perdidas: 0, janelaMin: 30 };
    expect(avisoDeSessaoQuebrada({ agora: T, placar: parada })).toBeUndefined();
  });

  it('NÃO toca com perda parcial: 24% se perdia numa instância sadia', () => {
    const sadia = { legiveis: 1072, perdidas: 342, janelaMin: 30 };
    expect(avisoDeSessaoQuebrada({ agora: T, placar: sadia })).toBeUndefined();
  });

  it('NÃO toca com uma perda solta', () => {
    const solta = { legiveis: 0, perdidas: 1, janelaMin: 30 };
    expect(avisoDeSessaoQuebrada({ agora: T, placar: solta })).toBeUndefined();
  });

  it('respeita o intervalo entre avisos', () => {
    const l = { agora: T, placar: quebrada, ultimoAviso: T - 30 * 60_000 };
    expect(avisoDeSessaoQuebrada(l)).toBeUndefined();
    expect(
      avisoDeSessaoQuebrada({ ...l, agora: T + 31 * 60_000 }),
    ).toBeTruthy();
  });

  it('o texto nomeia a instância, o número e o conserto', () => {
    const t = textoDaSessaoQuebrada('whatsapp', quebrada);
    expect(t).toContain('whatsapp');
    expect(t).toContain('9');
    expect(t).toContain('/setup');
    // ⛔ a frase que fez o alarme antigo virar papel de parede
    expect(t).not.toContain('não sabe distinguir');
  });
});

// ---------------------------------------------------------------------------
// Os DOIS defeitos encontrados medindo o alarme em produção, no dia em que ele
// nasceu (21/12/2026). Os dois o deixariam inerte, em silêncio, para sempre.
// ---------------------------------------------------------------------------

describe('o que quase deixou o alarme inerte', () => {
  const T = 1_800_000_000_000;
  const JANELA = 30 * 60_000;

  // ⛔ O bot fala sem parar (cron, SLA, cobranças) e o upsert devolve o eco.
  // Contar isso como prova mantinha `legiveis > 0` para sempre.
  it('eco do próprio bot não vale como prova de vida', () => {
    const v = new VigiaDeDescriptografia(60_000, 5_000, JANELA);
    for (let i = 0; i < 20; i++) v.chegou(`eco${i}`, T, false);
    for (let i = 0; i < 8; i++) v.falhou(`x${i}`, '55@s.whatsapp.net', T);
    v.expirados(T + 61_000);
    const placar = v.placar(T + 61_000);
    expect(placar.legiveis).toBe(0);
    expect(avisoDeSessaoQuebrada({ agora: T + 61_000, placar })).toBeTruthy();
  });

  it('mas mensagem de outra pessoa continua valendo e cala o alarme', () => {
    const v = new VigiaDeDescriptografia(60_000, 5_000, JANELA);
    v.chegou('de-paciente', T, true);
    for (let i = 0; i < 8; i++) v.falhou(`x${i}`, '55@s.whatsapp.net', T);
    v.expirados(T + 61_000);
    const placar = v.placar(T + 61_000);
    expect(placar.legiveis).toBe(1);
    expect(
      avisoDeSessaoQuebrada({ agora: T + 61_000, placar }),
    ).toBeUndefined();
  });

  // ⛔ A rajada: 77 erros na reconexão e nada depois. Sem varredura por tempo,
  // a última rajada nunca vira perda — e é ela que prova a sessão quebrada.
  it('a rajada que não é seguida de nada precisa ser varrida por tempo', () => {
    const v = new VigiaDeDescriptografia(60_000, 5_000, JANELA);
    for (let i = 0; i < 9; i++) v.falhou(`r${i}`, '55@s.whatsapp.net', T);
    // sem varrer, o placar não enxerga nada, por mais que o tempo passe
    expect(v.placar(T + 10 * 60_000).perdidas).toBe(0);
    expect(v.aguardando).toBe(9);
    // varrendo, viram perda e o alarme toca
    v.expirados(T + 10 * 60_000);
    const placar = v.placar(T + 10 * 60_000);
    expect(placar.perdidas).toBe(9);
    expect(
      avisoDeSessaoQuebrada({ agora: T + 10 * 60_000, placar }),
    ).toBeTruthy();
  });
});
