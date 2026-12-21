import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

import { CAMPANHAS, campanhaDaAbertura } from './campanhas.js';
import {
  necessidadeCirurgica,
  perfilDe,
  temDescontoDeConsulta,
} from './vagas.js';

/**
 * ⛔ SEGUNDO INVENTÁRIO DAS MESMAS FRASES, e por isso este teste.
 *
 * `crm_origem.py` já cataloga as frases pré-preenchidas, para o relatório de
 * origem dos leads. `campanhas.ts` as cataloga de novo, para o host saber a
 * necessidade na hora. São usos diferentes e nenhum dos dois alcança o outro — o
 * relatório roda em container, com só `/workspace/group` montado.
 *
 * Mesma situação das duas tabelas de feriado, e o projeto já tem o padrão:
 * duplica e policia (ver `crm-chave-copias.test.ts`, `cnn-client-copias.test.ts`).
 *
 * ⚠️ O que se cobra é o PREFIXO, que é o que de fato casa. Se alguém editar um
 * anúncio e mudar a frase só num lado, o relatório passa a contar num balde e o
 * host a classificar no outro — e os dois pareceriam funcionar.
 */
const CRM = fs.readFileSync(
  path.join(
    process.cwd(),
    'groups/whatsapp_atendimento-dra-marina/scripts/crm_origem.py',
  ),
  'utf-8',
);

describe('as frases de campanha batem com o relatório de origem', () => {
  it('todo prefixo do host existe no crm_origem.py', () => {
    for (const c of CAMPANHAS) {
      expect(
        CRM.includes(c.prefixo),
        `prefixo "${c.prefixo}" não está em crm_origem.py`,
      ).toBe(true);
    }
  });

  it('e o rótulo é o mesmo dos dois lados', () => {
    for (const c of CAMPANHAS) {
      expect(CRM.includes(c.rotulo), `rótulo "${c.rotulo}"`).toBe(true);
    }
  });
});

describe('a necessidade que a campanha atribui', () => {
  /**
   * ⛔ O MOTIVO DE TUDO ISTO, medido em 21/12/2026: a frase da catarata dava
   * `cirurgica=false`, `desconto=false` e perfil `particular` — fila de ROTINA
   * para um lead de campanha de CIRURGIA, sem o desconto de plano não atendido.
   */
  // ⚠️ MUDOU EM 21/12/2026, quando as frases do site entraram: nem toda campanha
  // é cirúrgica. "gostaria de agendar uma consulta oftalmológica" declara
  // ROTINA, e injetar isso é tão útil quanto injetar cirurgia — poupa a mesma
  // pergunta. A versão anterior deste teste varria TODAS as campanhas exigindo
  // fila cirúrgica, e quebrou certo: a asserção tinha virado mentira.
  //
  // O que vale para todas é o teste abaixo (perfil declarado e coerente). Este
  // cobra, nomeando, as que precisam ser cirúrgicas.
  it('as de cirurgia caem na fila cirúrgica, com desconto', () => {
    const cirurgicas = CAMPANHAS.filter((c) =>
      necessidadeCirurgica(c.necessidade),
    );
    expect(cirurgicas.length, 'nenhuma campanha cirúrgica').toBeGreaterThan(2);
    for (const c of cirurgicas) {
      expect(temDescontoDeConsulta(c.necessidade, 'Bradesco'), c.rotulo).toBe(
        true,
      );
      expect(perfilDe(c.necessidade, 'Bradesco'), c.rotulo).toMatch(
        /^(particular-cirurgia|catarata-plano)$/,
      );
    }
  });

  /**
   * ⛔ TODA campanha tem de produzir um perfil de agenda. Necessidade que não
   * vira perfil é pior que necessidade nenhuma: o host acha que sabe o que a
   * pessoa quer, e a agenda não encontra pista para procurar.
   */
  it('toda necessidade injetada resolve para um perfil', () => {
    for (const c of CAMPANHAS) {
      const p = perfilDe(c.necessidade, 'Unimed');
      expect(p, `${c.rotulo} não resolve perfil`).toBeTruthy();
    }
  });

  // ⚠️ As do SITE que são genéricas NÃO estão aqui, e isso é proposital: elas
  // não dizem qual avaliação, então não há necessidade a injetar. Ficam só no
  // relatório de origem. A de "vista cansada" também fica de fora — presbiopia
  // pode virar óculos, lente ou cirurgia, e quem decide é a avaliação.
  it('as genéricas do site não injetam necessidade', () => {
    for (const m of [
      'Olá! Conheci a Dra. Marina Costa pelo site e gostaria de agendar uma avaliação.',
      'Olá, vim pelo site e gostaria de agendar uma avaliação.',
      'Olá! Conheci a Dra. Marina pelo site e gostaria de informações sobre os tratamentos para vista cansada.',
    ])
      expect(campanhaDaAbertura(m), m.slice(0, 40)).toBeNull();
  });

  // ⛔ Catarata NÃO é refrativa: são duas filas, dois textos de preço e dois
  // enquadramentos. "Independência dos óculos após os 40" soa refrativo e não é
  // — foi preciso o Thiago dizer qual era, porque do texto não se deduz.
  it('a de catarata não vira refrativa', () => {
    const cat = CAMPANHAS.find((c) => c.rotulo.includes('independência'))!;
    expect(cat.necessidade).toContain('catarata');
    expect(cat.necessidade).not.toMatch(/refrativ/i);
  });
});

describe('o casamento por prefixo', () => {
  // ⚠️ O texto pré-preenchido é EDITÁVEL: quatro pessoas já completaram a frase
  // antes de enviar. Casamento exato perderia justamente quem demonstrou mais
  // intenção.
  it('aceita a frase completada pelo remetente', () => {
    const m = campanhaDaAbertura(
      'Olá! Gostaria de avaliar as possibilidades de independência dos ' +
        'óculos, tenho 52 anos e uso multifocal',
    );
    expect(m?.necessidade).toBe('cirurgia de catarata');
  });

  it('não depende de acento nem de caixa', () => {
    expect(
      campanhaDaAbertura(
        'ola! gostaria de avaliar as possibilidades de independencia dos oculos',
      )?.rotulo,
    ).toBe(CAMPANHAS[1].rotulo);
  });

  // ⛔ As duas frases começam igual ("Olá! Gostaria de a..."). O prefixo diverge
  // no VERBO — agendar contra avaliar — e encurtar manda uma para o balde da
  // outra.
  it('não confunde as duas campanhas entre si', () => {
    expect(
      campanhaDaAbertura(
        'Olá! Gostaria de agendar uma avaliação para cirurgia refrativa com a Dra. Marina',
      )?.necessidade,
    ).toBe('cirurgia refrativa');
    expect(
      campanhaDaAbertura(
        'Olá! Gostaria de avaliar as possibilidades de independência dos óculos.',
      )?.necessidade,
    ).toBe('cirurgia de catarata');
  });

  /**
   * ⚠️ "pode deixar aberta pra outras aberturas" (Thiago, 21/12/2026). Isto NÃO
   * é um filtro de quem a Lara atende: quem chega por outra via é atendido
   * igual, só sem necessidade pré-sabida.
   */
  it('outras aberturas devolvem null, e seguem sendo atendidas', () => {
    for (const m of [
      'oi',
      'bom dia',
      'Olá! Posso ter mais informações sobre isso?',
      'quanto custa a consulta?',
      '',
    ])
      expect(campanhaDaAbertura(m), JSON.stringify(m)).toBeNull();
  });
});
