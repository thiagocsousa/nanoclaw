import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const RAIZ = fs.mkdtempSync(path.join(os.tmpdir(), 'revisao-'));
const PASTA = 'whatsapp_atendimento-teste';

vi.mock('./config.js', async (orig) => ({
  ...(await orig<typeof import('./config.js')>()),
  GROUPS_DIR: RAIZ,
}));

let mod: typeof import('./revisao-humana.js');

beforeEach(async () => {
  process.env.REVISAO_HUMANA_FOLDERS = PASTA;
  process.env.REVISAO_JID = '120363000@g.us';
  process.env.REVISAO_FOLDER = 'whatsapp_main';
  fs.mkdirSync(path.join(RAIZ, PASTA), { recursive: true });
  fs.rmSync(path.join(RAIZ, PASTA, 'respostas_pendentes.json'), {
    force: true,
  });
  vi.resetModules();
  mod = await import('./revisao-humana.js');
});

afterEach(() => {
  delete process.env.REVISAO_HUMANA_FOLDERS;
  delete process.env.REVISAO_JID;
});

const pendente = () => ({
  chatJid: '5586999@s.whatsapp.net',
  partes: ['A avaliação é R$ 430,00.', 'Poderia me informar seu nome?'],
  intencao: 'preco_consulta',
  pergunta: 'quanto é a consulta?',
});

describe('quem aprova', () => {
  it('só o destino da revisão', () => {
    expect(mod.podeAprovar('120363000@g.us')).toBe(true);
    expect(mod.podeAprovar('5586999@s.whatsapp.net')).toBe(false);
  });

  // ⚠️ O default é a DM do Thiago, NÃO o grupo. Sem REVISAO_JID apontando para
  // o grupo, um "ok R7K2" mandado lá seria ignorado em silêncio: a recepção
  // acha que aprovou e o paciente não recebe nada.
  it('o destino vem do env, não do escalonamento', () => {
    expect(mod.destinoDaRevisao().jid).toBe('120363000@g.us');
  });
});

describe('fila de aprovação', () => {
  it('guarda as partes e devolve na aprovação, em ordem', () => {
    const p = mod.registraParaRevisao(PASTA, pendente());
    expect(p.codigo).toMatch(/^[A-Z0-9]{4}$/);
    const a = mod.aprova(PASTA, p.codigo);
    expect(a?.partes).toEqual([
      'A avaliação é R$ 430,00.',
      'Poderia me informar seu nome?',
    ]);
    expect(a?.chatJid).toBe('5586999@s.whatsapp.net');
  });

  it('aprovar duas vezes não reenvia', () => {
    const p = mod.registraParaRevisao(PASTA, pendente());
    expect(mod.aprova(PASTA, p.codigo)).toBeDefined();
    expect(mod.aprova(PASTA, p.codigo)).toBeUndefined();
  });

  it('código errado não derruba nada', () => {
    mod.registraParaRevisao(PASTA, pendente());
    expect(mod.aprova(PASTA, 'ZZZZ')).toBeUndefined();
    expect(mod.lePendentes(PASTA)).toHaveLength(1);
  });

  it('caixa do código não importa', () => {
    const p = mod.registraParaRevisao(PASTA, pendente());
    expect(mod.aprova(PASTA, p.codigo.toLowerCase())).toBeDefined();
  });

  // Deploy reinicia o processo, e a revisão pode estar no meio. Se a pendência
  // morar só na memória, o paciente espera para sempre e ninguém sabe.
  it('sobrevive a reinício: está em arquivo', async () => {
    const p = mod.registraParaRevisao(PASTA, pendente());
    vi.resetModules();
    const outro = await import('./revisao-humana.js');
    expect(outro.lePendentes(PASTA).map((x) => x.codigo)).toEqual([p.codigo]);
  });
});

describe('a resposta não some entre aprovar e entregar (Codex, 19/10/2026)', () => {
  // A primeira versão removia da fila ANTES do envio. Reinício ou falha de rede
  // no meio apagava a única cópia: repetir "ok CODIGO" não recuperava nada, e o
  // paciente ficava sem a confirmação de uma consulta já marcada.
  it('aprovar NÃO remove: só `concluiEnvio` remove', () => {
    const p = mod.registraParaRevisao(PASTA, pendente());
    expect(mod.aprova(PASTA, p.codigo)).toBeDefined();
    expect(mod.lePendentes(PASTA)).toHaveLength(1);
    mod.concluiEnvio(PASTA, p.codigo);
    expect(mod.lePendentes(PASTA)).toHaveLength(0);
  });

  it('aprovar duas vezes não manda duas vezes', () => {
    const p = mod.registraParaRevisao(PASTA, pendente());
    expect(mod.aprova(PASTA, p.codigo)).toBeDefined();
    expect(mod.aprova(PASTA, p.codigo)).toBeUndefined();
  });

  it('envio que falha volta à fila e pode ser reaprovado', () => {
    const p = mod.registraParaRevisao(PASTA, pendente());
    mod.aprova(PASTA, p.codigo);
    mod.devolveAFila(PASTA, p.codigo);
    expect(mod.aprova(PASTA, p.codigo)).toBeDefined();
  });

  it('sobrevive a reinício mesmo depois de aprovada', async () => {
    const p = mod.registraParaRevisao(PASTA, pendente());
    mod.aprova(PASTA, p.codigo);
    vi.resetModules();
    const outro = await import('./revisao-humana.js');
    expect(outro.lePendentes(PASTA).map((x) => x.codigo)).toEqual([p.codigo]);
  });
});

describe('a escada de cobrança', () => {
  const deps = () => {
    const enviadas: string[] = [];
    let alarmes = 0;
    return {
      enviadas,
      alarmes: () => alarmes,
      sendMessage: (_j: string, t: string) => void enviadas.push(t),
      tocaAlarme: () => {
        alarmes += 1;
      },
    };
  };

  it('nada nos primeiros minutos', async () => {
    mod.registraParaRevisao(PASTA, pendente());
    const d = deps();
    await mod.tickRevisaoSla(d, Date.now() + 60_000);
    expect(d.enviadas).toEqual([]);
  });

  it('cobra depois de 3 min, dizendo que o paciente está sem resposta', async () => {
    const p = mod.registraParaRevisao(PASTA, pendente());
    const d = deps();
    await mod.tickRevisaoSla(d, Date.now() + 4 * 60_000);
    expect(d.enviadas).toHaveLength(1);
    expect(d.enviadas[0]).toContain(p.codigo);
    expect(d.enviadas[0]).toContain('sem resposta');
  });

  it('cobra UMA vez, não a cada minuto', async () => {
    mod.registraParaRevisao(PASTA, pendente());
    const d = deps();
    const t = Date.now() + 4 * 60_000;
    await mod.tickRevisaoSla(d, t);
    await mod.tickRevisaoSla(d, t + 60_000);
    expect(d.enviadas).toHaveLength(1);
  });

  // Marcação já feita é urgente: esquecer deixa alguém com consulta na agenda
  // e sem saber. O alarme do escalonamento só toca em urgente.
  // ⚠️ `tocaAlarme` é await. Durante ele uma aprovação pode tirar A da fila e
  // uma resposta nova pode inserir B. Gravar o snapshot antigo ressuscitava A
  // (reenviando) ou apagava B (deixando outro paciente sem resposta).
  it('o que entra DURANTE o alarme não é apagado', async () => {
    const a = mod.registraParaRevisao(PASTA, { ...pendente(), jaMarcou: true });
    const d = deps();
    let b: string | undefined;
    const comInsercao = {
      ...d,
      tocaAlarme: () => {
        b = mod.registraParaRevisao(PASTA, pendente()).codigo;
      },
    };
    await mod.tickRevisaoSla(comInsercao, Date.now() + 6 * 60_000);
    const fila = mod.lePendentes(PASTA).map((x) => x.codigo);
    expect(fila).toContain(a.codigo);
    expect(fila).toContain(b);
  });

  it('o que SAI durante o alarme não ressuscita', async () => {
    const a = mod.registraParaRevisao(PASTA, { ...pendente(), jaMarcou: true });
    const d = deps();
    const comRemocao = {
      ...d,
      tocaAlarme: () => {
        mod.aprova(PASTA, a.codigo);
        mod.concluiEnvio(PASTA, a.codigo);
      },
    };
    await mod.tickRevisaoSla(comRemocao, Date.now() + 6 * 60_000);
    expect(mod.lePendentes(PASTA)).toHaveLength(0);
  });

  it('resposta com marcação feita toca alarme', async () => {
    mod.registraParaRevisao(PASTA, { ...pendente(), jaMarcou: true });
    const d = deps();
    await mod.tickRevisaoSla(d, Date.now() + 6 * 60_000);
    expect(d.alarmes()).toBe(1);
  });

  it('e avisa que o horário já está na agenda', () => {
    const p = mod.registraParaRevisao(PASTA, { ...pendente(), jaMarcou: true });
    expect(mod.textoDaRevisao(p)).toContain('JÁ ESTÁ na agenda');
  });

  // A propriedade central: nada sai sozinho. Se ninguém aprovar, o paciente
  // não recebe — nem depois de uma hora.
  it('NUNCA envia sozinha, por mais que demore', async () => {
    mod.registraParaRevisao(PASTA, pendente());
    const d = deps();
    await mod.tickRevisaoSla(d, Date.now() + 60 * 60_000);
    // Só cobrança e alarme saem, e só para o destino da revisão.
    expect(mod.lePendentes(PASTA)).toHaveLength(1);
  });
});

describe('a mensagem que o grupo recebe', () => {
  it('traz a pergunta, as partes numeradas e o código', () => {
    const p = mod.registraParaRevisao(PASTA, pendente());
    const t = mod.textoDaRevisao(p);
    expect(t).toContain('quanto é a consulta?');
    expect(t).toContain('*1.* A avaliação é R$ 430,00.');
    expect(t).toContain('*2.* Poderia me informar seu nome?');
    expect(t).toContain(`ok ${p.codigo}`);
  });
});

/**
 * MODO OBSERVAÇÃO: a trava da semana de 20/10/2026.
 *
 * Decisão do Thiago: a Lara lê o grupo real, a resposta vai só para o grupo de
 * teste, e quem responde o paciente é a secretária humana. É TRAVA e não
 * convenção — "não vamos aprovar nenhuma" bastaria se ninguém errasse, e um
 * `ok R7K2` digitado por engano liberaria mensagem para paciente REAL.
 */
describe('modo observação', () => {
  const PASTA_OBS = 'whatsapp_obs-teste';

  beforeEach(() => {
    process.env.REVISAO_HUMANA_FOLDERS = PASTA_OBS;
    process.env.OBSERVACAO_FOLDERS = PASTA_OBS;
    process.env.REVISAO_JID = '55999@g.us';
  });

  it('aprova RECUSA: nada sai ao paciente', async () => {
    vi.resetModules();
    const m = await import('./revisao-humana.js');
    expect(m.emObservacao(PASTA_OBS)).toBe(true);
    // DM observa; o chat do GRUPO, na mesma pasta, não.
    expect(m.emObservacao(PASTA_OBS, '5586999@s.whatsapp.net')).toBe(true);
    expect(m.emObservacao(PASTA_OBS, '120363@g.us')).toBe(false);
    const p = m.registraParaRevisao(PASTA_OBS, {
      chatJid: '5586999@s.whatsapp.net',
      partes: ['A avaliação é R$ 430,00.'],
      intencao: 'preco_consulta',
      pergunta: 'quanto custa?',
      jaMarcou: false,
    });
    // A pendência EXISTE — é registro para leitura humana.
    expect(m.lePendentes(PASTA_OBS).map((x) => x.codigo)).toContain(p.codigo);
    // Mas aprovar não devolve nada: não há o que enviar.
    expect(m.aprova(PASTA_OBS, p.codigo)).toBeUndefined();
    expect(m.aprovaEmQualquerPasta(p.codigo)).toBeUndefined();
    // E segue na fila, não foi marcada como em voo.
    const ainda = m.lePendentes(PASTA_OBS).find((x) => x.codigo === p.codigo);
    expect(ainda?.enviando).toBeFalsy();
  });

  it('o texto pede VEREDITO e nunca promete envio', async () => {
    vi.resetModules();
    const m = await import('./revisao-humana.js');
    const p = m.registraParaRevisao(PASTA_OBS, {
      chatJid: '5586999@s.whatsapp.net',
      partes: ['Tenho quarta, dia 21/10, às 17:40.'],
      intencao: 'horario_oferta',
      pergunta: 'tem horario?',
      jaMarcou: false,
    });
    const t = m.textoDaRevisao(p, true);
    // ⛔ MUDOU EM 21/12/2026. Até aqui o texto de observação só avisava que nada
    // tinha sido enviado, e NÃO convidava a responder — correto e inútil: dois
    // meses produziram 777 propostas e nenhum registro de acerto, porque o
    // julgamento acontecia na cabeça de quem lia e sumia na rolagem do grupo.
    // Sem contagem, "até eu confiar nela" não tem como chegar.
    //
    // Agora ele pede veredito. O `ok` em observação GRAVA e segue recusando o
    // envio — `aprova` continua devolvendo undefined, o que o teste acima prova.
    expect(t).toContain('Nada foi enviado ao paciente');
    expect(t).toContain(`ok ${p.codigo}`);
    expect(t).toContain(`nao ${p.codigo}`);
    // ⛔ A PROPRIEDADE QUE NÃO PODE CAIR: o texto de observação nunca promete
    // envio. Era isto que a asserção antiga protegia, e é o que fica.
    expect(t).not.toMatch(/para enviar ao paciente/i);
    // Sem o modo, o convite volta: a trava é por pasta, não global.
    expect(m.textoDaRevisao(p, false)).toContain(`ok ${p.codigo}`);
  });

  // E o SLA fica calado: sem isto, TODA resposta da semana geraria cobrança e
  // alarme, porque ninguém vai aprovar nenhuma. O Thiago pediu o alarme
  // desligado no mesmo dia. Verificado por sabotagem: sem o `continue`, uma
  // pendência de 1h já dispara 1 alarme.
  it('o SLA não cobra nem alarma em observação', async () => {
    vi.resetModules();
    const m = await import('./revisao-humana.js');
    m.registraParaRevisao(PASTA_OBS, {
      chatJid: '5586999@s.whatsapp.net',
      partes: ['teste'],
      intencao: 'preco_consulta',
      pergunta: 'quanto custa?',
      // `jaMarcou` torna a pendência URGENTE, que é o caso que mais alarma.
      jaMarcou: true,
    });
    const enviadas: string[] = [];
    let alarmes = 0;
    await m.tickRevisaoSla(
      {
        sendMessage: (_j: string, t: string) => {
          enviadas.push(t);
        },
        tocaAlarme: async () => {
          alarmes += 1;
        },
      } as never,
      Date.now() + 60 * 60 * 1000,
    );
    expect(enviadas.length).toBe(0);
    expect(alarmes).toBe(0);
  });

  // ⚠️ O PAR QUE IMPORTA MAIS: na MESMA pasta, o chat de GRUPO continua
  // respondendo. É o que a suíte precisa — pôr a pasta inteira em observação
  // calaria a passada, e foi por isso que a trava virou por chat.
  it('o chat de grupo na mesma pasta continua aprovando', async () => {
    vi.resetModules();
    const m = await import('./revisao-humana.js');
    const p = m.registraParaRevisao(PASTA_OBS, {
      chatJid: '120363275085162068@g.us',
      partes: ['Tenho quarta às 17:40.'],
      intencao: 'horario_oferta',
      pergunta: 'tem horario?',
      jaMarcou: false,
    });
    expect(m.emObservacao(PASTA_OBS, p.chatJid)).toBe(false);
    expect(m.aprova(PASTA_OBS, p.codigo)?.codigo).toBe(p.codigo);
  });

  // E o SLA cobra o grupo e cala a DM, na mesma pasta e no mesmo tick.
  it('o SLA cobra o grupo e cala a DM', async () => {
    vi.resetModules();
    const m = await import('./revisao-humana.js');
    for (const chatJid of ['5586999@s.whatsapp.net', '120363999@g.us']) {
      m.registraParaRevisao(PASTA_OBS, {
        chatJid,
        partes: ['teste'],
        intencao: 'preco_consulta',
        pergunta: 'quanto custa?',
        jaMarcou: true,
      });
    }
    const enviadas: string[] = [];
    let alarmes = 0;
    await m.tickRevisaoSla(
      {
        sendMessage: (_j: string, t: string) => {
          enviadas.push(t);
        },
        tocaAlarme: async () => {
          alarmes += 1;
        },
      } as never,
      Date.now() + 60 * 60 * 1000,
    );
    // Exatamente um alarme: o do grupo. A DM não gerou nada.
    expect(alarmes).toBe(1);
  });

  // ⚠️ O par que segura: pasta FORA da observação continua aprovando. Uma trava
  // global desligaria a revisão de verdade quando ela for ao ar.
  it('pasta fora da observação continua aprovando', async () => {
    process.env.REVISAO_HUMANA_FOLDERS = `${PASTA_OBS},whatsapp_normal-teste`;
    process.env.OBSERVACAO_FOLDERS = PASTA_OBS;
    vi.resetModules();
    const m = await import('./revisao-humana.js');
    expect(m.emObservacao('whatsapp_normal-teste')).toBe(false);
    const p = m.registraParaRevisao('whatsapp_normal-teste', {
      chatJid: '5586999@s.whatsapp.net',
      partes: ['ok'],
      intencao: 'preco_consulta',
      pergunta: 'quanto custa?',
      jaMarcou: false,
    });
    expect(m.aprova('whatsapp_normal-teste', p.codigo)?.codigo).toBe(p.codigo);
  });
});

/**
 * A trava de CONFIGURAÇÃO da observação de DM.
 *
 * Ler DM de paciente numa pasta que não está em observação faria a Lara
 * RESPONDER paciente real. A diferença entre observar e ir ao ar não pode ser
 * um erro de digitação no `.env`.
 */
describe('pastaDeObservacaoDeDm', () => {
  it('vazio é o estado seguro, sem motivo de erro', async () => {
    process.env.OBSERVACAO_FOLDERS = 'whatsapp_dm';
    process.env.REVISAO_HUMANA_FOLDERS = 'whatsapp_dm';
    vi.resetModules();
    const m = await import('./revisao-humana.js');
    expect(m.pastaDeObservacaoDeDm('')).toEqual({ folder: '' });
    expect(m.pastaDeObservacaoDeDm('   ')).toEqual({ folder: '' });
  });

  it('aceita quando a pasta está em observação E em revisão', async () => {
    process.env.OBSERVACAO_FOLDERS = 'whatsapp_dm';
    process.env.REVISAO_HUMANA_FOLDERS = 'whatsapp_dm';
    vi.resetModules();
    const m = await import('./revisao-humana.js');
    expect(m.pastaDeObservacaoDeDm('whatsapp_dm').folder).toBe('whatsapp_dm');
  });

  // ⛔ O caso que mata: pasta fora da observação. Sem a recusa, a Lara
  // responderia paciente real na primeira mensagem.
  it('RECUSA pasta fora de OBSERVACAO_FOLDERS', async () => {
    process.env.OBSERVACAO_FOLDERS = 'outra_pasta';
    process.env.REVISAO_HUMANA_FOLDERS = 'whatsapp_dm';
    vi.resetModules();
    const m = await import('./revisao-humana.js');
    const r = m.pastaDeObservacaoDeDm('whatsapp_dm');
    expect(r.folder).toBe('');
    expect(r.motivo).toContain('OBSERVACAO_FOLDERS');
  });

  // E recusa o inverso também: em observação mas sem revisão, a resposta não
  // tem para onde ir — ninguém observaria nada, e isso é falha silenciosa.
  it('RECUSA pasta sem REVISAO_HUMANA_FOLDERS', async () => {
    process.env.OBSERVACAO_FOLDERS = 'whatsapp_dm';
    process.env.REVISAO_HUMANA_FOLDERS = 'outra_pasta';
    vi.resetModules();
    const m = await import('./revisao-humana.js');
    const r = m.pastaDeObservacaoDeDm('whatsapp_dm');
    expect(r.folder).toBe('');
    expect(r.motivo).toContain('REVISAO_HUMANA_FOLDERS');
  });
});

// --- retemResposta e podeMostrarPresenca ---

/**
 * ⛔ O incidente de 20/10/2026: com a observação ligada, 13 mensagens
 * "Só um instante." chegaram a 5 pacientes reais. A retenção excluía
 * `escalar` — correto no modo revisão, inverso em observação.
 */
describe('retemResposta', () => {
  const DM = '558699999999@s.whatsapp.net';
  const GRUPO = '120363000@g.us';

  beforeEach(async () => {
    process.env.OBSERVACAO_FOLDERS = PASTA;
    vi.resetModules();
    mod = await import('./revisao-humana.js');
  });
  afterEach(() => {
    delete process.env.OBSERVACAO_FOLDERS;
  });

  it('EM OBSERVAÇÃO retém até o escalonamento', () => {
    // Este é o caso do incidente. "Só um instante." é mensagem ao paciente.
    expect(mod.retemResposta(PASTA, DM, 'escalar')).toBe(true);
  });

  it('em observação retém a resposta normal também', () => {
    expect(mod.retemResposta(PASTA, DM, 'responder')).toBe(true);
    expect(mod.retemResposta(PASTA, DM, 'marcar')).toBe(true);
  });

  it('CONTROLE NEGATIVO: em GRUPO o escalonamento passa direto', () => {
    // A exclusão original existe por uma razão boa e tem de continuar valendo
    // onde ela vale: o humano já vai ver o caso, e pedir que ele aprove a
    // mensagem que diz "olha isto" é volta inútil. Grupo nunca é observado.
    expect(mod.retemResposta(PASTA, GRUPO, 'escalar')).toBe(false);
    expect(mod.retemResposta(PASTA, GRUPO, 'responder')).toBe(true);
  });

  it('CONTROLE NEGATIVO: pasta sem revisão não retém nada', () => {
    expect(mod.retemResposta('whatsapp_outra', DM, 'responder')).toBe(false);
    expect(mod.retemResposta('whatsapp_outra', DM, 'escalar')).toBe(false);
  });
});

describe('podeMostrarPresenca', () => {
  const DM = '558699999999@s.whatsapp.net';

  beforeEach(async () => {
    process.env.OBSERVACAO_FOLDERS = PASTA;
    vi.resetModules();
    mod = await import('./revisao-humana.js');
  });
  afterEach(() => {
    delete process.env.OBSERVACAO_FOLDERS;
  });

  it('NÃO mostra "digitando" em DM observada', () => {
    // Presença é egresso: o paciente via atividade do número da clínica mesmo
    // quando nada seria enviado, porque o setTyping dispara 169 linhas antes
    // da retenção.
    expect(mod.podeMostrarPresenca(PASTA, DM)).toBe(false);
  });

  it('CONTROLE NEGATIVO: mostra em grupo e em pasta não observada', () => {
    expect(mod.podeMostrarPresenca(PASTA, '120363000@g.us')).toBe(true);
    expect(mod.podeMostrarPresenca('whatsapp_outra', DM)).toBe(true);
  });
});

// --- podeEntregar: a trava da Fase 2 ---

describe('podeEntregar', () => {
  const DM = '558699999999@s.whatsapp.net';
  const GRUPO = '120363000@g.us';

  beforeEach(async () => {
    process.env.OBSERVACAO_FOLDERS = PASTA;
    vi.resetModules();
    mod = await import('./revisao-humana.js');
  });
  afterEach(() => {
    delete process.env.OBSERVACAO_FOLDERS;
  });

  it('RECUSA o turno em DM observada', () => {
    // O caso do incidente, agora no instante do envio em vez de num ponto do
    // fluxo: vale para texto, imagem, documento e presença igualmente.
    expect(
      mod.podeEntregar({ alvo: DM, origem: 'turno', folderDoAlvo: PASTA }),
    ).toBe(false);
  });

  it('PERMITE os pipelines da clínica na MESMA DM', () => {
    // ⚠️ É isto que o bloqueio por alvo quebraria: o lembrete da consulta, a
    // auto-resposta, a nota fiscal e a avaliação pós-consulta. Um paciente que
    // escrevesse na semana deixaria de receber o lembrete da PRÓPRIA consulta.
    for (const origem of ['script', 'revisao', 'alerta'] as const) {
      expect(mod.podeEntregar({ alvo: DM, origem, folderDoAlvo: PASTA })).toBe(
        true,
      );
    }
  });

  it('quem NÃO declara origem falha FECHADO', () => {
    // Um chamador novo que esqueça de declarar é recusado em observação, em vez
    // de vazar. É a única parte do desenho que sobrevive a alguém esquecer.
    expect(mod.podeEntregar({ alvo: DM, folderDoAlvo: PASTA })).toBe(false);
  });

  it('sem saber a pasta, recusa o turno enquanto houver observação ligada', () => {
    expect(mod.podeEntregar({ alvo: DM, origem: 'turno' })).toBe(false);
  });

  it('CONTROLE NEGATIVO: grupo sempre passa', () => {
    // Revisão, alerta e o próprio grupo de teste dependem disto.
    expect(
      mod.podeEntregar({ alvo: GRUPO, origem: 'turno', folderDoAlvo: PASTA }),
    ).toBe(true);
  });

  it('CONTROLE NEGATIVO: DM de pasta NÃO observada passa', () => {
    expect(
      mod.podeEntregar({
        alvo: DM,
        origem: 'turno',
        folderDoAlvo: 'whatsapp_outra',
      }),
    ).toBe(true);
  });
});

describe('podeEntregar sem observação ligada', () => {
  const DM = '558699999999@s.whatsapp.net';

  beforeEach(async () => {
    delete process.env.OBSERVACAO_FOLDERS;
    vi.resetModules();
    mod = await import('./revisao-humana.js');
  });

  it('CONTROLE NEGATIVO: com observação desligada, tudo passa', () => {
    // Sem isto, a trava derrubaria o funcionamento normal da clínica.
    expect(mod.podeEntregar({ alvo: DM, origem: 'turno' })).toBe(true);
    expect(mod.podeEntregar({ alvo: DM })).toBe(true);
    expect(mod.algumaPastaEmObservacao()).toBe(false);
  });
});

// --- chaveDaSessao ---

describe('chaveDaSessao', () => {
  const DM = '558699999999@s.whatsapp.net';
  const OUTRA_DM = '558688888888@s.whatsapp.net';
  const GRUPO = '120363000@g.us';

  beforeEach(async () => {
    process.env.OBSERVACAO_FOLDERS = PASTA;
    vi.resetModules();
    mod = await import('./revisao-humana.js');
  });
  afterEach(() => {
    delete process.env.OBSERVACAO_FOLDERS;
  });

  it('DMs observadas DIFERENTES têm sessões diferentes', () => {
    // ⛔ O defeito medido em 21/10/2026: a sessão era por PASTA, e a observação
    // põe todas as DMs na mesma pasta — um agente, uma sessão, todos os
    // pacientes, contexto de um no turno do outro. A pergunta "Quanto custa a
    // cirurgia refrativa?" recebeu o texto de `menor_de_idade` porque o modelo
    // classificou mensagem de OUTRO paciente.
    const a = mod.chaveDaSessao(PASTA, DM);
    const b = mod.chaveDaSessao(PASTA, OUTRA_DM);
    expect(a).not.toBe(b);
    expect(a).toContain(DM);
  });

  it('CONTROLE NEGATIVO: grupo continua com a PASTA como chave', () => {
    // A chave vai na tabela `sessions` (coluna group_folder) e o
    // task-scheduler consulta por pasta. Mudar tudo quebraria os dois.
    expect(mod.chaveDaSessao(PASTA, GRUPO)).toBe(PASTA);
  });

  it('CONTROLE NEGATIVO: DM de pasta NÃO observada continua pela pasta', () => {
    // A DM do Thiago (whatsapp_main) e a da Marina não mudam de chave.
    expect(mod.chaveDaSessao('whatsapp_marina', DM)).toBe('whatsapp_marina');
  });
});

/**
 * ⛔ O VEREDITO, de 21/12/2026 — o instrumento que faltava para "até eu confiar
 * nela" poder chegar.
 *
 * A observação roda desde outubro e acumulou 777 propostas com ZERO registro de
 * acerto. Não por negligência: `aprova` recusa em observação, de propósito — um
 * `ok` digitado por engano liberaria mensagem a paciente real —, e não havia
 * onde anotar o julgamento. Ele acontecia na cabeça de quem lia e sumia na
 * rolagem do grupo.
 */
describe('o veredito', () => {
  const PASTA_OBS = 'whatsapp_obs-teste';

  beforeEach(() => {
    process.env.REVISAO_HUMANA_FOLDERS = PASTA_OBS;
    process.env.OBSERVACAO_FOLDERS = PASTA_OBS;
    process.env.REVISAO_JID = '55999@g.us';
    fs.mkdirSync(path.join(RAIZ, PASTA_OBS), { recursive: true });
    for (const f of ['respostas_pendentes.json', 'vereditos.jsonl'])
      fs.rmSync(path.join(RAIZ, PASTA_OBS, f), { force: true });
    vi.resetModules();
  });

  it('reconhece "nao CODIGO" nas formas que alguém digita', async () => {
    const m = await import('./revisao-humana.js');
    for (const t of [
      'nao R7K2',
      'não R7K2',
      'NAO r7k2',
      'n R7K2',
      'errado R7K2',
      'ruim R7K2',
    ])
      expect(m.codigoDoNao(t), t).toBe('R7K2');
  });

  // ⛔ "no" NÃO conta: em português é preposição ("no grupo", "no horário"), e
  // um "no R7K2" seria fácil de digitar sem querer — registrando como errada uma
  // proposta que ninguém julgou.
  it('não confunde a preposição "no"', async () => {
    const m = await import('./revisao-humana.js');
    expect(m.codigoDoNao('no R7K2')).toBeUndefined();
    expect(m.codigoDoNao('não')).toBeUndefined();
    expect(m.codigoDoNao('nao foi isso que eu quis dizer')).toBeUndefined();
  });

  it('grava certo e errado, e APPEND em vez de reescrever', async () => {
    const m = await import('./revisao-humana.js');
    const a = m.registraParaRevisao(PASTA_OBS, {
      chatJid: '5586999@s.whatsapp.net',
      partes: ['uma'],
      intencao: 'preco_consulta',
      pergunta: 'quanto?',
      jaMarcou: false,
    });
    const b = m.registraParaRevisao(PASTA_OBS, {
      chatJid: '5586998@s.whatsapp.net',
      partes: ['outra'],
      intencao: 'abertura',
      pergunta: 'oi',
      jaMarcou: false,
    });
    m.registraVeredito(PASTA_OBS, a, true);
    m.registraVeredito(PASTA_OBS, b, false);
    // ⛔ Mudar de ideia é LINHA NOVA, não correção — senão a contagem depende de
    // quem editou por último.
    m.registraVeredito(PASTA_OBS, a, false);

    const fp = path.join(RAIZ, PASTA_OBS, 'vereditos.jsonl');
    const linhas = fs
      .readFileSync(fp, 'utf-8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    expect(linhas).toHaveLength(3);
    expect(linhas.map((x) => x.certo)).toEqual([true, false, false]);
    expect(linhas[0].intencao).toBe('preco_consulta');
    // ⛔ A pergunta do paciente NÃO entra: o veredito conta acerto, e o arquivo
    // vive na pasta do grupo. O `codigo` liga à pendência, que já a tem.
    for (const l of linhas) expect(l.pergunta).toBeUndefined();
  });

  it('acha a pendência pelo código, em qualquer pasta', async () => {
    const m = await import('./revisao-humana.js');
    const p = m.registraParaRevisao(PASTA_OBS, {
      chatJid: '5586999@s.whatsapp.net',
      partes: ['x'],
      intencao: 'abertura',
      pergunta: 'oi',
      jaMarcou: false,
    });
    expect(m.achaPendente(p.codigo)?.pendente.intencao).toBe('abertura');
    expect(m.achaPendente(p.codigo.toLowerCase())?.folder).toBe(PASTA_OBS);
    expect(m.achaPendente('ZZZZ')).toBeUndefined();
  });
});

/**
 * ⛔ AS DUAS PORTAS DO VEREDITO. O `nao` e o `ok` em observação são tratados no
 * laço de mensagens (`index.ts`), e o que não pode acontecer é um deles enviar.
 */
describe('o laço trata veredito sem enviar', () => {
  it('index.ts grava veredito e não entrega em observação', async () => {
    const idx = fs.readFileSync(
      path.join(import.meta.dirname, 'index.ts'),
      'utf-8',
    );
    const i = idx.indexOf('const codigoNao = codigoDoNao(trimmed);');
    expect(i, 'o parser do `nao` sumiu do laço').toBeGreaterThan(0);
    const bloco = idx.slice(i, i + 2600);
    // Grava nos dois caminhos.
    expect(bloco).toContain(
      'registraVeredito(achadoP.folder, achadoP.pendente, false)',
    );
    expect(bloco).toContain(
      'registraVeredito(achadoP.folder, achadoP.pendente, true)',
    );
    // ⛔ E os dois RETORNAM antes de qualquer envio ao paciente.
    // ⚠️ `return true;` desde 24/12/2026, não `return;`. O bloco saiu de dentro
    // do `onMessage` e virou `trataComandoDeRevisao`, que devolve "tratei" —
    // porque havia DOIS caminhos de mensagem e só um chamava este código: a
    // passada injeta direto no banco e o `ok` dela ia inteiro ao agente.
    //
    // O que este teste checa continua sendo o mesmo: depois de registrar o
    // veredito, o fluxo PARA. Se um dia alguém tirar o return, a resposta sai
    // ao paciente em modo observação — que é o incidente de 20/10/2026.
    expect(bloco).toMatch(
      /registrado como \*errado\*[\s\S]{0,400}return true;/,
    );
    expect(bloco).toMatch(/modo observação[\s\S]{0,500}return true;/);
  });

  // ⛔ O gate de contato novo afrouxa SÓ em observação. Fora dela ele barra,
  // como desde 12/12/2026.
  it('o gate afrouxa apenas em observação', async () => {
    const canal = fs.readFileSync(
      path.join(import.meta.dirname, 'channels', 'whatsapp.ts'),
      'utf-8',
    );
    expect(canal).toContain('const soPropoe = emObservacao(dono, chatJid);');
    expect(canal).toContain('if ((!veredito.novo || jaFalou) && !soPropoe) {');
  });
});

// ---------------------------------------------------------------------------
// O TEXTO DA COBRANÇA, reescrito em 22/12/2026. Ele pedia `ok` para tudo, e
// naquele dia a fila tinha 7 pendentes de paciente (todos de dois dias antes)
// e 11 de passada: a instrução padrão estava errada em 17 dos 18.
// ---------------------------------------------------------------------------

describe('textoDaCobranca', () => {
  const AG = Date.parse('2026-12-22T23:00:00Z');
  // ⚠️ Número INVENTADO. Este repositório é público: nada de telefone real
  // em arquivo versionado.
  const PACIENTE = '558690000001@s.whatsapp.net';
  const GRUPO = '120363275085162068@g.us';

  it('paciente recente: diz de quem é e pede ok', () => {
    const t = mod.textoDaCobranca(
      { codigo: 'DNWH', quando: AG - 3 * 60_000, chatJid: PACIENTE },
      AG,
    );
    expect(t).toContain('3 min');
    expect(t).toContain('(86) 9000-0001');
    expect(t).toContain('ok DNWH');
  });

  it('passada: NÃO pede ok, e avisa que é medição', () => {
    const t = mod.textoDaCobranca(
      { codigo: 'X4M6', quando: AG - 68 * 60_000, chatJid: GRUPO },
      AG,
    );
    expect(t).toContain('passada');
    expect(t).toContain('Não responda');
    expect(t).not.toContain('ok X4M6');
    // ⛔ e não inventa um paciente onde não há
    expect(t).not.toContain('Paciente:');
  });

  it('velho demais: NÃO pede ok, e diz por quê', () => {
    const t = mod.textoDaCobranca(
      { codigo: 'U443', quando: AG - 2 * 86_400_000, chatJid: PACIENTE },
      AG,
    );
    expect(t).toContain('2 dias');
    expect(t).toContain('fora de contexto');
    expect(t).not.toContain('ok U443');
  });

  it('a fronteira do velho é 24 h, e 23 h ainda pede ok', () => {
    const quase = mod.textoDaCobranca(
      { codigo: 'AAAA', quando: AG - 23 * 3_600_000, chatJid: PACIENTE },
      AG,
    );
    expect(quase).toContain('ok AAAA');
    const passou = mod.textoDaCobranca(
      { codigo: 'BBBB', quando: AG - mod.VELHO_DEMAIS_MS, chatJid: PACIENTE },
      AG,
    );
    expect(passou).not.toContain('ok BBBB');
  });

  // ⛔ AS DUAS PONTAS, amarradas em 22/12/2026. Dividir o texto em três
  // variantes fez as duas novas escaparem do `ehCobranca` do harness, e a
  // passada contou o recado do host como resposta da Lara: 7 falhas de
  // `travessao` que eram minhas, do mesmo dia. O travessão veio junto porque
  // a suíte o proíbe globalmente e este texto cai no chat que ela lê.
  it('nenhuma variante usa travessão, que a suíte proíbe', () => {
    const variantes = [
      { codigo: 'AAAA', quando: AG - 60_000, chatJid: PACIENTE },
      { codigo: 'BBBB', quando: AG - 60_000, chatJid: GRUPO },
      { codigo: 'CCCC', quando: AG - 3 * 86_400_000, chatJid: PACIENTE },
    ];
    for (const v of variantes) {
      expect(mod.textoDaCobranca(v, AG)).not.toContain('—');
    }
  });

  it('toda variante é reconhecível pelo filtro do harness', () => {
    // As mesmas marcas que `ehCobranca`, em `scripts/testar-lara.py`, procura.
    const MARCAS = [
      'esperando aprovação',
      'não de paciente',
      'Velho demais para enviar',
    ];
    const variantes = [
      { codigo: 'AAAA', quando: AG - 60_000, chatJid: PACIENTE },
      { codigo: 'BBBB', quando: AG - 60_000, chatJid: GRUPO },
      { codigo: 'CCCC', quando: AG - 3 * 86_400_000, chatJid: PACIENTE },
    ];
    for (const v of variantes) {
      const t = mod.textoDaCobranca(v, AG);
      expect(MARCAS.some((m) => t.includes(m))).toBe(true);
    }
  });

  it('horário já marcado continua avisando', () => {
    const t = mod.textoDaCobranca(
      {
        codigo: 'RJ3G',
        quando: AG - 7 * 60_000,
        chatJid: PACIENTE,
        jaMarcou: true,
      },
      AG,
    );
    expect(t).toContain('já está na agenda');
  });
});

describe('idadeLegivel', () => {
  it('troca de unidade onde um humano trocaria', () => {
    expect(mod.idadeLegivel(3 * 60_000)).toBe('3 min');
    expect(mod.idadeLegivel(59 * 60_000)).toBe('59 min');
    expect(mod.idadeLegivel(60 * 60_000)).toBe('1 h');
    expect(mod.idadeLegivel(23 * 3_600_000)).toBe('23 h');
    expect(mod.idadeLegivel(24 * 3_600_000)).toBe('1 dia');
    expect(mod.idadeLegivel(50 * 3_600_000)).toBe('2 dias');
  });
});
