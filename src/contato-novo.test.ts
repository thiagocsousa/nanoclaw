import { describe, expect, it } from 'vitest';

import { avaliaContato, chaveTelefone, jaConversou } from './contato-novo.js';

// ⛔ Números INVENTADOS. O repositório é PÚBLICO.
const JID = '5500000000001@s.whatsapp.net';
const OUTRO = '5500000000002@s.whatsapp.net';
// A chave de OUTRO, calculada pela mesma regra: 55 + DDD + 8 últimos.
const CONHECIDOS = new Set(['550000000002']);

describe('chaveTelefone', () => {
  // ⚠️ Mesma regra do `chave()` dos scripts Python: metade dos cadastros tem
  // o 9º dígito e metade não, e comparar string crua racha a mesma pessoa.
  it('faz 12 e 13 dígitos do mesmo celular baterem', () => {
    expect(chaveTelefone('5586994151066')).toBe(chaveTelefone('558694151066'));
  });

  it('recusa o que não é telefone', () => {
    expect(chaveTelefone('')).toBeNull();
    expect(chaveTelefone('123')).toBeNull();
  });
});

describe('jaConversou', () => {
  const idAtual = 'MSG-ATUAL';

  // ⛔ O TESTE QUE IMPORTA. `captureSlaTimeline` roda ANTES da decisão, então
  // a mensagem atual já está no arquivo. Sem ignorar `idAtual`, todo contato
  // pareceria conhecido e a Lara nunca responderia a ninguém.
  it('ignora a própria mensagem, que o SLA já gravou', () => {
    const linhas = [{ id: idAtual, jid: JID, direction: 'in' }];
    expect(jaConversou(JID, linhas, idAtual)).toBe(false);
  });

  it('acha conversa anterior do mesmo número', () => {
    const linhas = [
      { id: 'ANTIGA', jid: JID, direction: 'in' },
      { id: idAtual, jid: JID, direction: 'in' },
    ];
    expect(jaConversou(JID, linhas, idAtual)).toBe(true);
  });

  // ⚠️ Os dois sentidos: se a clínica mandou lembrete e ninguém respondeu,
  // existe relação, e a Lara não deve abrir conversa como se não houvesse.
  it('mensagem que a clínica mandou também conta', () => {
    const linhas = [{ id: 'SAIDA', jid: JID, direction: 'out' }];
    expect(jaConversou(JID, linhas, idAtual)).toBe(true);
  });

  it('não confunde com outro número', () => {
    const linhas = [{ id: 'ANTIGA', jid: OUTRO, direction: 'in' }];
    expect(jaConversou(JID, linhas, idAtual)).toBe(false);
  });
});

describe('avaliaContato', () => {
  it('novo é quem nunca escreveu E não tem cadastro', () => {
    expect(avaliaContato(JID, [], 'X', CONHECIDOS)).toEqual({
      novo: true,
      motivo: 'novo',
    });
  });

  it('com cadastro não é novo, mesmo sem nunca ter escrito', () => {
    expect(avaliaContato(OUTRO, [], 'X', CONHECIDOS).novo).toBe(false);
    expect(avaliaContato(OUTRO, [], 'X', CONHECIDOS).motivo).toBe(
      'tem-cadastro',
    );
  });

  /**
   * ⛔ FALHA FECHADA, e é a trava mais importante do arquivo. Sem o retrato de
   * pacientes — arquivo ausente, vazio ou o cron que o gera quebrado — TODO
   * contato pareceria novo e a Lara passaria a falar com a base inteira. O
   * custo de recusar é ela calar; o de aceitar é ela abordar 1.368 pessoas.
   */
  it('sem o retrato de pacientes, ninguém é novo', () => {
    const v = avaliaContato(JID, [], 'X', new Set());
    expect(v.novo).toBe(false);
    expect(v.motivo).toBe('sem-retrato');
  });
});

/**
 * ⛔ A trava do lado do canal: o gate tem de estar ANTES de o turno nascer.
 * Pô-lo depois faria a Lara classificar a conversa e só então descobrir que
 * não deveria — é o mesmo erro de pôr a trava de horário em `expedienteSegura`
 * em vez de no laço da DM observada, que o Thiago viu em produção em 15 min.
 */
describe('o gate mora no lugar certo do canal', () => {
  const fs = require('fs') as typeof import('fs');
  const path = require('path') as typeof import('path');
  const FONTE = fs.readFileSync(
    path.join(process.cwd(), 'src/channels/whatsapp.ts'),
    'utf-8',
  );
  const LACO = FONTE.slice(
    FONTE.indexOf('private async processaDmsEmObservacao'),
    FONTE.indexOf('private async captureSlaTimeline'),
  );

  it('decide antes de extrair conteúdo e abrir turno', () => {
    const gate = LACO.indexOf('avaliaContato(');
    const turno = LACO.indexOf('conteudoDaMensagem(');
    expect(gate, 'o gate sumiu do laço').toBeGreaterThan(-1);
    expect(turno).toBeGreaterThan(-1);
    expect(gate, 'o gate precisa vir ANTES do turno').toBeLessThan(turno);
  });

  /**
   * ⛔ CAPTURA NÃO É TURNO, e confundir os dois quebrou a vigia em produção.
   *
   * Em 16/12/2026 o Thiago recebeu "Observação sem captura — nenhuma mensagem
   * de paciente há 475 min" com pacientes escrevendo o tempo todo: eram todos
   * contatos conhecidos, e o `continue` deste gate acontecia ANTES do
   * `onMessage`, que é onde a vigia era alimentada.
   *
   * Falso alarme é pior que alarme nenhum: treina a pessoa a ignorar o
   * verdadeiro. O sinal de captura tem de vir antes de qualquer trava.
   */
  it('sinaliza captura ANTES do gate', () => {
    const sinal = LACO.indexOf('registraCaptura?.(');
    const gate = LACO.indexOf('avaliaContato(');
    expect(sinal, 'o sinal de captura sumiu do laço').toBeGreaterThan(-1);
    expect(sinal, 'capturar vem antes de decidir').toBeLessThan(gate);
  });

  it('contato conhecido não vira turno — o laço continua', () => {
    const i = LACO.indexOf('contato-novo: NÃO é novo');
    expect(i).toBeGreaterThan(-1);
    expect(LACO.slice(i, i + 700)).toContain('continue;');
  });

  // ⛔ Em observação NADA vai ao paciente: o aviso vai para a revisão.
  it('o aviso vai para a revisão, nunca para o paciente', () => {
    const i = LACO.indexOf('contato-novo: NÃO é novo');
    const bloco = LACO.slice(i, i + 700);
    expect(bloco).toContain('destinoDaRevisao()');
    expect(bloco).not.toContain('chatJid,\n            `');
  });
});
