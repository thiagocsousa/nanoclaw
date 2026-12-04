import { readFileSync } from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

/**
 * O retorno anual passou a ENVIAR sozinho em 04/12/2026, e com isso três
 * propriedades do script deixaram de ser detalhe e passaram a ser a
 * autorização para escrever a um paciente. Elas vivem em Python, fora do
 * alcance do tipo — então o que dá para cobrar é a forma do arquivo.
 *
 * ⛔ Por que vale a pena cobrar isto, e não é teste de fachada: o script
 * mandou 7 mensagens em 2026 e ficou 5 meses sem mandar nenhuma. Código que
 * roda pouco é onde o `clean_phone` adivinhando o 9º dígito sobreviveu 7 meses
 * — e com envio automático esse bug produz "enviado" para ninguém, em volume.
 */
const SCRIPTS = path.join(
  import.meta.dirname,
  '..',
  'groups',
  'whatsapp_marina',
  'scripts',
);
const fonte = (nome: string) => readFileSync(path.join(SCRIPTS, nome), 'utf-8');

describe('retorno anual — o que não pode voltar a ser verdade', () => {
  it('não adivinha o 9º dígito do celular', () => {
    const src = fonte('retorno_anual.py');
    const corpo = src.slice(src.indexOf('def clean_phone'));
    const cleanPhone = corpo.slice(0, corpo.indexOf('\ndef '));
    // A forma do bug: cortar um dígito do meio por len == 13.
    expect(cleanPhone).not.toMatch(/digits\[:4\]\s*\+\s*digits\[5:\]/);
    expect(cleanPhone).not.toMatch(/==\s*13/);
  });

  it('não acorda o agente nem pede seleção a ninguém', () => {
    const src = fonte('retorno_anual.py');
    expect(src).not.toMatch(/"wakeAgent":\s*True/);
    expect(src).not.toMatch(/Quais devem receber/);
  });

  it('mantém as travas que autorizam o envio', () => {
    const src = fonte('retorno_anual.py');
    // Lista de exclusão: a única defesa contra escrever para a família de um
    // paciente falecido (a CNN não tem campo de óbito).
    expect(src).toContain('retorno_nao_enviar.json');
    // Teto diário: acima dele não envia NADA.
    expect(src).toContain('TETO_DIARIO');
    // Marcador do dia: rodar duas vezes não manda duas vezes.
    expect(src).toContain('retorno_marcador.json');
    // Um envio por aparelho.
    expect(src).toContain('telefone_repetido');
    // E o marcador é gravado ANTES de chamar o agendador, não depois.
    expect(src.indexOf('MARCADOR.write_text')).toBeLessThan(
      src.indexOf('subprocess.run'),
    );
  });

  // ⚠️ O arquivo de exclusão NÃO é versionado, de propósito: a recepção o
  // edita direto na VM, e `git pull --ff-only` do deploy quebraria se ele
  // fosse rastreado. Então o que se cobra aqui é o leitor tolerar a ausência —
  // sem isso, uma VM nova derruba o pipeline inteiro na primeira execução.
  it('o leitor da exclusão tolera arquivo ausente ou torto', () => {
    const src = fonte('retorno_anual.py');
    const corpo = src.slice(src.indexOf('def le_exclusao'));
    const leExclusao = corpo.slice(0, corpo.indexOf('\ndef '));
    expect(leExclusao).toMatch(/except Exception:\s*\n\s*return set\(\)/);
  });
});
