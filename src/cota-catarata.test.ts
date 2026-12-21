import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

import { planoComCotaDeCatarata } from './convenio.js';
import { perfilDe } from './vagas.js';

/**
 * ⛔ A COTA DA AVALIAÇÃO DE CATARATA, policiada entre o host e o script.
 *
 * Regra do Thiago em 21/12/2026: *"podemos marcar por qualquer um dos 3 planos
 * naquela janela de 7 dias"*, com o teto de 5/dia valendo para os três.
 *
 * O host decide o PERFIL (`perfilDe`) e o script decide a ARITMÉTICA (janela,
 * teto, encaixe). Se os dois discordarem sobre quais planos são "os 3", o host
 * manda para uma pista que o script trata com outra regra — e os dois parecem
 * funcionar.
 */
const SCRIPT = fs.readFileSync(
  path.join(
    process.cwd(),
    'groups/whatsapp_atendimento-teste/scripts/iclinic_vagas.py',
  ),
  'utf-8',
);
const CNN = fs.readFileSync(
  path.join(process.cwd(), 'groups/whatsapp_atendimento-teste/scripts/cnn.py'),
  'utf-8',
);

describe('os três planos da catarata', () => {
  it('o host reconhece Unimed, IASPI e IPMT, com os apelidos', () => {
    for (const c of [
      'Unimed',
      'unimed',
      'IASPI',
      'IAPEP',
      'PLAMTA',
      'IPMT',
      'PLANTE',
    ])
      expect(planoComCotaDeCatarata(c), c).toBe(true);
  });

  // ⛔ Plano fora dos três não entra na janela: ele não cobre a cirurgia, então
  // não há autorização para esperar.
  it('e recusa o resto', () => {
    for (const c of [
      'Bradesco',
      'Amil',
      'SulAmérica',
      'particular',
      '',
      undefined,
    ])
      expect(planoComCotaDeCatarata(c), String(c)).toBe(false);
  });

  it('e isso vira a pista `catarata-plano`', () => {
    for (const c of ['Unimed', 'IASPI', 'IPMT'])
      expect(perfilDe('cirurgia de catarata', c), c).toBe('catarata-plano');
    expect(perfilDe('cirurgia de catarata', 'Bradesco')).toBe(
      'particular-cirurgia',
    );
  });
});

describe('a aritmética do script', () => {
  it('o perfil existe e conta cota', () => {
    expect(SCRIPT).toMatch(/"catarata-plano":\s*\("unimed",\s*True\)/);
  });

  /**
   * ⛔ OS IDS NÃO SÃO CHUTE: vêm de `cnn.NOME_DO_CONVENIO`, lido de
   * `/tipo-convenio/lista` em 24/10/2026. Este teste cobra que os três ids da
   * cota continuem sendo os de Unimed, IASPI e IPMT naquela tabela — se alguém
   * trocar um número aqui, a cota passa a contar outro convênio em silêncio.
   */
  it('os ids batem com a tabela de convênios da CNN', () => {
    const esperado: Record<string, string> = {
      CONVENIO_UNIMED: 'Unimed',
      CONVENIO_IASPI: 'IASPI',
      CONVENIO_IPMT: 'IPMT',
    };
    for (const [constante, nome] of Object.entries(esperado)) {
      const m = SCRIPT.match(new RegExp(`${constante} = (\\d+)`));
      expect(m, `${constante} não declarado`).toBeTruthy();
      expect(
        CNN.includes(`${m![1]}: "${nome}"`),
        `${constante} = ${m![1]} não é ${nome} em cnn.NOME_DO_CONVENIO`,
      ).toBe(true);
    }
  });

  // ⛔ A assimetria que isto evita: antes de 21/12/2026 a cota contava SÓ
  // `idTipoConvenio == CONVENIO_UNIMED`. Pôr os três na mesma cota sem mudar o
  // contador faria a cota barrar os três e só um enchê-la.
  it('a cota da catarata soma os três, e a da Unimed segue só Unimed', () => {
    // ⚠️ Fecha em `\n}`, não no primeiro `}`: os VALORES são conjuntos, e o
    // primeiro `}` é o de `{CONVENIO_UNIMED}`. A primeira versão deste teste
    // cortava ali e media um bloco truncado.
    const i = SCRIPT.indexOf('CONVENIOS_DA_COTA = {');
    const bloco = SCRIPT.slice(i, SCRIPT.indexOf('\n}', i));
    expect(bloco).toMatch(/"unimed":\s*\{CONVENIO_UNIMED\}/);
    expect(bloco).toMatch(
      /"catarata-plano":\s*\{CONVENIO_UNIMED,\s*CONVENIO_IASPI,\s*CONVENIO_IPMT\}/,
    );
    // ⚠️ NÃO se asserta mais a expressão literal do contador
    // (`por_convenio[idc] = ...`, `n_cota = sum(...)`). Aquilo fixava uma
    // IMPLEMENTAÇÃO: renomear `idc` quebrava um teste TS sem nada quebrado, e
    // pior, passava se a aritmética estivesse certa na string e errada no
    // efeito. O contrato entre os dois processos é QUAIS ids dividem a cota — é
    // o que as asserções acima cobram.
  });

  // ⚠️ Refrativa NÃO entrou na janela: `unimed-cirurgia` segue sem cota. O plano
  // não autoriza a AVALIAÇÃO naqueles casos — só na catarata.
  it('unimed-cirurgia continua sem cota', () => {
    expect(SCRIPT).toMatch(/"unimed-cirurgia":\s*\("unimed",\s*False\)/);
    expect(perfilDe('cirurgia refrativa', 'Unimed')).toBe('unimed-cirurgia');
  });
});
