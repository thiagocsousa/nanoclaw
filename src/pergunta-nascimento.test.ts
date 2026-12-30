import { describe, expect, it } from 'vitest';
import fs from 'fs';
import { faltamNaTriagem, fraseDeTriagem } from './triagem.js';
import { idadeDe, temIdadeDeCatarata } from './idade.js';

/**
 * O portão pré-oferta pergunta a DATA DE NASCIMENTO, não a idade.
 *
 * ⛔ Até 30/12/2026 ele perguntava "qual a sua idade?", e o paciente dava a
 * mesma informação DUAS vezes: um número antes da oferta, e a data no aceite
 * (`CAMPOS_DA_MARCACAO` é `['nome','nascimento']`). Pedido do Thiago.
 *
 * ⚠️ Não é só economia de teclado. `idade.ts` já documentava a borda cara —
 * 54 → 55 põe paciente numa janela de plano a que não tem direito — e o próprio
 * arquivo dizia, em 21/12/2026, que *"a triagem JÁ coleta a data de nascimento
 * ... 'perguntar a idade' não precisa de pergunta nova: precisa de alguém LENDO
 * o que já se pergunta"*. A resposta foi uma pergunta nova; este diff desfaz
 * isso.
 *
 * Idade envelhece sozinha e a data não: "58" lembrado em dezembro vale menos em
 * março, e o slot sobrevive 4h (`VALIDO_MS`).
 */
describe('o portão pré-oferta pede a data de nascimento', () => {
  const tabela = JSON.parse(
    fs.readFileSync(
      'groups/whatsapp_atendimento-teste/templates.json',
      'utf-8',
    ),
  ) as { intencoes: Record<string, { textos?: string[]; quando?: string }> };
  const texto = (tabela.intencoes.pergunta_idade.textos ?? [])[0] ?? '';

  it('o texto pede a data, e não os anos', () => {
    expect(texto).toMatch(/data de nascimento/i);
    expect(texto, 'não pode mais perguntar a idade').not.toMatch(
      /qual a sua idade/i,
    );
  });

  it('o `quando` manda a resposta para o slot `nascimento`', () => {
    // O classificador lê este campo. Com ele apontando para `idade`, a resposta
    // "12/03/1968" iria para o slot errado e o aceite perguntaria de novo.
    expect(tabela.intencoes.pergunta_idade.quando).toMatch(/`nascimento`/);
  });

  it('e com a data na mão, o ACEITE deixa de pedir nascimento', () => {
    // É o ganho que justifica a troca: um campo a menos na pergunta de depois,
    // então não é um turno a mais — é um turno a menos no total.
    const semNada = faltamNaTriagem({}, ['nome', 'nascimento']);
    expect(semNada).toEqual(['nome', 'nascimento']);

    const comData = faltamNaTriagem({ nascimento: '12/03/1968' }, [
      'nome',
      'nascimento',
    ]);
    expect(comData).toEqual(['nome']);

    const frase = fraseDeTriagem(
      { nascimento: '12/03/1968' },
      { apenas: ['nome', 'nascimento'], proposito: 'Para eu confirmar, ' },
    );
    expect(frase).toMatch(/nome/i);
    expect(frase, 'não pede o que já sabe').not.toMatch(/nascimento/i);
  });

  it('a resposta em ANOS continua valendo: gente responde "58"', () => {
    // ⛔ A troca não pode quebrar quem ignora a pergunta e diz a idade. O host
    // lê os dois campos e a idade dita vence a data — ver `idadeDe`.
    expect(idadeDe(undefined, '58')).toBe(58);
    expect(idadeDe('12/03/1968', undefined, [2026, 12, 30])).toBe(58);
    expect(temIdadeDeCatarata('12/03/1968', undefined, [2026, 12, 30])).toBe(
      true,
    );
  });

  it('quem calcula a idade é o host, e a data completa resolve a borda', () => {
    // ⛔ O MESMO nascimento, as duas formas, no MESMO dia. Com ano solto a
    // idade pode estar um ano ACIMA da real, então o corte exige folga e o
    // paciente de 55 não é reconhecido — falha fechada, de propósito. Com a
    // data completa o número vale direto.
    //
    // É a metade do motivo de perguntar a data: a outra é que ela já é o campo
    // que a marcação exige.
    const hoje: [number, number, number] = [2026, 6, 15];
    expect(idadeDe('1971', undefined, hoje)).toBe(55);
    expect(temIdadeDeCatarata('1971', undefined, hoje)).toBe(false);

    expect(idadeDe('01/01/1971', undefined, hoje)).toBe(55);
    expect(temIdadeDeCatarata('01/01/1971', undefined, hoje)).toBe(true);
  });

  it('o aniversário que ainda não veio desconta um ano', () => {
    // ⚠️ E o "hoje" sai de `dataLocal`, não de `new Date()` em UTC: Teresina é
    // UTC-3, a data UTC vira às 21h LOCAIS, e a janela da Lara vai até 22h.
    // Entre 21h e meia-noite, quem faz aniversário amanhã era contado um ano
    // mais velho — e na borda 54→55 isso põe paciente numa janela de plano a
    // que ele não tem direito.
    expect(idadeDe('30/12/1971', undefined, [2026, 12, 29])).toBe(54);
    expect(idadeDe('30/12/1971', undefined, [2026, 12, 30])).toBe(55);
  });
});
