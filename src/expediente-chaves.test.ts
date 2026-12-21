import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

/**
 * ⛔ TODA CHAVE LIDA TEM DE ESTAR NA LISTA DO `readEnvFile`.
 *
 * `env()` em `expediente.ts` não lê `process.env`: lê de um objeto montado no
 * import, a partir de uma lista FIXA de chaves. Chave fora dessa lista devolve
 * string vazia, sempre, e o `.env` correto no servidor não muda nada.
 *
 * Isso já aconteceu de verdade, duas vezes:
 *
 * 1. `FORA_DO_EXPEDIENTE_FOLDERS` ficou de fora e a trava NASCEU MORTA — a Lara
 *    respondeu dentro do expediente por 50 minutos em produção, com o `.env`
 *    certo e o deploy certo. O teste de comportamento passava, porque setava
 *    `process.env` direto, que é o caminho que funciona.
 * 2. Em 21/12/2026 eu adicionei `LARA_SEMANA_INICIO` e as outras três e esqueci
 *    a lista de novo — no mesmo arquivo, três linhas abaixo do comentário que
 *    avisa sobre isso. Os padrões do código eram os valores certos, então nada
 *    quebraria; só um override no `.env` seria ignorado calado.
 *
 * Por isso a guarda é ESTRUTURAL e não de comportamento: ela lê o fonte e
 * compara os dois conjuntos. Não há como passar verde com a chave faltando.
 */
const FONTE = fs.readFileSync(
  path.join(import.meta.dirname, 'expediente.ts'),
  'utf-8',
);

function listaDeclarada(): Set<string> {
  const i = FONTE.indexOf('readEnvFile([');
  const bloco = FONTE.slice(i, FONTE.indexOf(']);', i));
  return new Set([...bloco.matchAll(/'([A-Z0-9_]+)'/g)].map((m) => m[1]));
}

/** Toda chave que o arquivo realmente consulta, por `env` ou `minutosDe`. */
function listaUsada(): Set<string> {
  const usadas = new Set<string>();
  for (const m of FONTE.matchAll(/\b(?:env|minutosDe)\(\s*'([A-Z0-9_]+)'/g))
    usadas.add(m[1]);
  return usadas;
}

describe('as chaves de ambiente do expediente', () => {
  it('toda chave consultada está declarada no readEnvFile', () => {
    const declaradas = listaDeclarada();
    const usadas = listaUsada();
    expect(
      usadas.size,
      'nenhuma chave encontrada: o regex quebrou',
    ).toBeGreaterThan(5);
    const faltando = [...usadas].filter((k) => !declaradas.has(k)).sort();
    expect(
      faltando,
      'chave consultada e não declarada: `env()` devolve vazio e a ' +
        'configuração fica parecendo aplicada sem estar',
    ).toEqual([]);
  });

  // O inverso importa menos, mas chave declarada e nunca lida é sinal de que
  // alguém renomeou pela metade — o `.env` do servidor segue com a antiga.
  it('toda chave declarada é de fato consultada', () => {
    const usadas = listaUsada();
    const orfas = [...listaDeclarada()].filter((k) => !usadas.has(k)).sort();
    expect(orfas, 'chave declarada que ninguém lê').toEqual([]);
  });

  // ⛔ As quatro da janela, nomeadas: é o pedido do Thiago de 21/12/2026 e o
  // teste acima é genérico demais para dizer QUAL sumiu se alguém apagar.
  it('as quatro da janela da Lara estão lá', () => {
    const d = listaDeclarada();
    for (const k of [
      'LARA_SEMANA_INICIO',
      'LARA_SEMANA_FIM',
      'LARA_SABADO_INICIO',
      'LARA_SABADO_FIM',
    ])
      expect(d.has(k), k).toBe(true);
  });
});
