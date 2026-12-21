import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

/**
 * ⛔ A RESPOSTA GENÉRICA SOBRE CONVÊNIO NÃO FALA DE CIRURGIA.
 *
 * Em 21/12/2026 eu escrevi, no `convenio_consulta`: *"Pelo convênio, o que
 * atendemos é a avaliação para cirurgia de catarata."* O Thiago barrou, e a
 * razão não é de tom:
 *
 *   *"se falarmos isso podemos ser denunciado junto ao plano por só priorizar
 *   atendimento de cirurgia."*
 *
 * A frase declarava, a QUALQUER pessoa que perguntasse "vocês atendem plano?",
 * que a clínica aceita o convênio só para o procedimento que lhe interessa. Isso
 * é política de seleção por procedimento, dita por escrito, para quem nem
 * perguntou de cirurgia — e vira prova.
 *
 * O caminho certo é o inverso e já está no código: DESCOBRIR PRIMEIRO. A idade
 * vem da triagem (`nascimento`) e a cirurgia anterior vem do
 * `pergunta_ja_operou`, as duas antes de qualquer oferta. Quando a indicação
 * aparece, ela é individual — não um anúncio de regra.
 *
 * ⚠️ O que se cobra aqui é a INTENÇÃO GENÉRICA. `convenio_cirurgia` fala de
 * cirurgia de propósito, porque foi isso que perguntaram; `criterios_cobertura_
 * refrativa` idem. A diferença é quem puxou o assunto.
 */
const TABELA = JSON.parse(
  fs.readFileSync(
    path.join(
      process.cwd(),
      'groups/whatsapp_atendimento-teste/templates.json',
    ),
    'utf-8',
  ),
) as {
  intencoes: Record<
    string,
    { textos?: string[]; textos_sem_slot?: string[]; quando?: string }
  >;
};

const textosDe = (nome: string): string[] => [
  ...(TABELA.intencoes[nome]?.textos ?? []),
  ...(TABELA.intencoes[nome]?.textos_sem_slot ?? []),
];

describe('a pergunta genérica de convênio', () => {
  it('não menciona cirurgia nem catarata', () => {
    const textos = textosDe('convenio_consulta');
    expect(textos.length).toBeGreaterThan(0);
    for (const t of textos) {
      const low = t.toLowerCase();
      for (const proibido of ['cirurg', 'catarata', 'refrativ']) {
        expect(
          low.includes(proibido),
          `"${proibido}" voltou ao convenio_consulta: ${t}`,
        ).toBe(false);
      }
    }
  });

  // ⛔ E não condiciona o convênio a procedimento nenhum. A forma perigosa é
  // "pelo convênio (só|o que atendemos é) <procedimento>", em qualquer redação.
  it('não condiciona o convênio a um procedimento', () => {
    for (const t of textosDe('convenio_consulta')) {
      expect(
        t.toLowerCase(),
        'frase que declara aceitar o plano só para certo procedimento',
      ).not.toMatch(/pelo conv[êe]nio[^.]*(s[óo]|apenas|o que atendemos)/);
    }
  });

  it('continua dizendo o que a pessoa precisa saber: é particular, e quanto', () => {
    const t = textosDe('convenio_consulta')[0];
    expect(t).toMatch(/particular/i);
    expect(t).toContain('{valor_consulta}');
  });
});

describe('a descoberta vem ANTES, e está no código', () => {
  const EXECUTOR = fs.readFileSync(
    path.join(process.cwd(), 'src/executor.ts'),
    'utf-8',
  );

  // ⛔ Se o gate sumir, a frase deixa de ser o único problema: a Lara passaria a
  // mandar 55+ para a pista de plano sem nunca ter perguntado nada.
  it('o gate pergunta da cirurgia anterior antes de ir à agenda', () => {
    expect(EXECUTOR).toContain("'pergunta_ja_operou'");
    expect(EXECUTOR).toContain('temIdadeDeCatarata');
    const i = EXECUTOR.indexOf('tabela.intencoes.pergunta_ja_operou');
    expect(i, 'gate não encontrado').toBeGreaterThan(0);
    // A condição de rotina: quem já declarou cirurgia não é perguntado.
    const cond = EXECUTOR.slice(i - 600, i);
    expect(cond).toContain('!necessidadeCirurgica');
  });
});
