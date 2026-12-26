import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

import { inspecionaSaida } from './output-guard.js';

/**
 * A Lara passa a atuar SÓ FORA do expediente (Thiago, 10/12/2026): dentro do
 * horário quem atende é gente. Com isso, TODO escalonamento dela acontece fora
 * do horário — e o "Só um instante." virou mentira, porque ninguém vem em
 * seguida.
 *
 * ⛔ Esse texto já vazou para paciente real. Em 20/10/2026, com a observação
 * ligada, 13 "Só um instante." chegaram a 5 pacientes; uma paciente que tinha
 * escrito que o olho doía recebeu seis. O texto novo não promete presença
 * imediata — diz quando a recepção responde.
 */
describe('escalonamento fora do expediente', () => {
  const TABELA = {
    telefonesAutorizados: ['86 99963-5479'],
  };

  it('o telefone da médica passa quando está autorizado', () => {
    const texto =
      'Entendo, e isso precisa de avaliação. Se for urgente o contato ' +
      'profissional da Dra. Marina é 86 99963-5479.';
    const v = inspecionaSaida(texto, { tabela: TABELA });
    expect(v.achados.some((a) => a.regra === 'telefone')).toBe(false);
    expect(v.bloqueado).toBe(false);
  });

  // ⛔ O que a guarda sempre existiu para impedir: um número que o modelo
  // escreveu. Pode ser o de outro paciente.
  it('qualquer OUTRO telefone continua bloqueado', () => {
    for (const n of ['86 98888-7777', '(86) 3226-1619', '11 91234-5678']) {
      const v = inspecionaSaida(`Ligue para ${n}`, { tabela: TABELA });
      expect(
        v.achados.some((a) => a.regra === 'telefone'),
        n,
      ).toBe(true);
      expect(v.bloqueado, n).toBe(true);
    }
  });

  // ⚠️ Sem a tabela nenhum número passa. É o comportamento de sempre, e é o
  // que vale se a tabela falhar ao carregar — falha fecha, não abre.
  it('sem tabela, nem o autorizado passa', () => {
    const v = inspecionaSaida('o contato é 86 99963-5479', {});
    expect(v.bloqueado).toBe(true);
  });

  it('o mesmo número em outra pontuação também passa', () => {
    for (const n of ['(86) 99963-5479', '86999635479', '86 99963 5479']) {
      const v = inspecionaSaida(`contato ${n}`, { tabela: TABELA });
      expect(
        v.achados.some((a) => a.regra === 'telefone'),
        n,
      ).toBe(false);
    }
  });
});

describe('a trava invertida de expediente', () => {
  // Importa aqui dentro porque `wantsSoForaDoExpediente` lê o `.env` a cada
  // chamada — o teste precisa mexer no `process.env` antes.
  it('só vale para a pasta configurada, e é desligada por padrão', async () => {
    const { wantsSoForaDoExpediente } = await import('./expediente.js');
    delete process.env.FORA_DO_EXPEDIENTE_FOLDERS;
    expect(wantsSoForaDoExpediente('whatsapp_atendimento-teste')).toBe(false);

    process.env.FORA_DO_EXPEDIENTE_FOLDERS = 'whatsapp_atendimento-teste';
    expect(wantsSoForaDoExpediente('whatsapp_atendimento-teste')).toBe(true);
    // ⛔ A pasta do atendimento humano NUNCA pode cair nisto por engano.
    expect(wantsSoForaDoExpediente('whatsapp_atendimento-dra-marina')).toBe(
      false,
    );
    expect(wantsSoForaDoExpediente(undefined)).toBe(false);
    delete process.env.FORA_DO_EXPEDIENTE_FOLDERS;
  });
});

describe('os textos de escalonamento', () => {
  it('nenhum promete presença imediata, e só o clínico traz telefone', async () => {
    const { readFileSync } = await import('fs');
    const path = await import('path');
    const t = JSON.parse(
      readFileSync(
        path.join(
          import.meta.dirname,
          '..',
          'groups',
          'whatsapp_atendimento-teste',
          'templates.json',
        ),
        'utf-8',
      ),
    );
    const escalam = Object.entries(t.intencoes as Record<string, any>).filter(
      ([, v]) => v.acao === 'escalar',
    );
    expect(escalam.length).toBeGreaterThanOrEqual(10);
    for (const [nome, v] of escalam) {
      const texto = (v.textos || [''])[0] as string;
      // ⛔ "Só um instante" é promessa de que alguém vem agora. Fora do
      // expediente ninguém vem, e esse texto já vazou para 5 pacientes reais.
      expect(texto, nome).not.toMatch(/s[óo] um instante/i);
      // ⛔ NENHUM texto de escalada traz telefone, nem literal nem em slot.
      //
      // Mudou em 21/12/2026: até então o `clinico` carregava
      // `{telefone_medica}`, o contato profissional da Dra. Marina, para quem
      // relatasse queixa fora do expediente. O Thiago trocou o destino por
      // HOSPITAL — "emergências devem ser encaminhadas pro hospital HUT" — e
      // escolheu SUBSTITUIR, não somar, depois de ver que isso tira o contato
      // dela de quem está com dor às 21h.
      //
      // A consequência boa: sem slot nenhum, `_telefones_autorizados` ficou
      // vazia, e lista vazia faz a guarda bloquear QUALQUER telefone. A
      // política ficou mais apertada do que era, não mais frouxa.
      expect(/\d{4}[-\s]?\d{4}/.test(texto), nome).toBe(false);
      expect(texto.includes('{telefone_medica}'), nome).toBe(false);
    }
    // ⛔ E a autorização foi junto. Deixar o número autorizado sem nenhum texto
    // que o use só afrouxaria a guarda sem servir a nada — o número passaria se
    // o modelo o escrevesse, e o modelo não deveria escrever telefone nenhum.
    const autorizados = Object.keys(t._telefones_autorizados).filter(
      (k) => !k.startsWith('_'),
    );
    expect(autorizados, 'telefone autorizado sem texto que o use').toEqual([]);

    // ⛔ O destino de emergência tem de estar escrito em algum lugar, senão a
    // substituição virou só remoção: paciente com dor às 21h ficaria sem o
    // telefone dela E sem para onde ir.
    expect(t.intencoes.clinico.textos[0]).toMatch(/HUT/);
    expect(t.intencoes.clinico.textos[0]).toMatch(/emerg[êe]ncia/i);
    // E que nenhum número literal tenha voltado para os TEXTOS. (O JSON
    // inteiro não serve: os comentários em prosa citam datas, e varrer tudo
    // dava falso positivo — foi o que aconteceu na primeira versão.)
    // ⚠️ URLs saem antes da checagem: os templates de endereço trazem link do
    // Google Maps com `cid=` de 19 dígitos, e a regex de telefone casava com um
    // pedaço dele. Falso positivo meu, não telefone. (A guarda de produção não
    // cai nisso porque exige fronteira de palavra no fim, e o CID continua em
    // dígito.)
    const todosOsTextos = Object.values(t.intencoes as Record<string, any>)
      .flatMap((v) => [...(v.textos || []), ...(v.textos_sem_slot || [])])
      .join(' ')
      .replace(/https?:\/\/\S+/g, '');
    expect(todosOsTextos).not.toMatch(/\d{4}[-\s]?\d{4}/);
  });
});

describe('a DM observada respeita o horário', () => {
  /**
   * ⛔ Este teste existe porque a trava estava no LUGAR ERRADO e o Thiago viu
   * em produção: 15 minutos depois de ligar, a Lara respondendo às 11h55.
   *
   * Eu a tinha posto em `expedienteSegura` (index.ts), que governa o laço de
   * mensagens — e a DM observada não passa por lá, vira turno no canal, em
   * `processaDmsEmObservacao`. Duas portas para o mesmo quarto, e eu tranquei
   * só uma.
   */
  it('o canal consulta a mesma trava que o laço', async () => {
    const { readFileSync } = await import('fs');
    const path = await import('path');
    const canal = readFileSync(
      path.join(import.meta.dirname, 'channels', 'whatsapp.ts'),
      'utf-8',
    );
    // ⚠️ Ancorar na ASSINATURA, não no nome: a primeira ocorrência do nome é
    // uma menção num comentário acima de um helper, e o teste media o
    // comentário em vez do método. Falso negativo meu, na primeira versão.
    const inicio = canal.indexOf('private async processaDmsEmObservacao(');
    expect(inicio, 'método não encontrado').toBeGreaterThan(0);
    const corpo = canal.slice(inicio);
    const ate = corpo.slice(0, corpo.indexOf('\n  private ', 10));
    expect(ate).toContain('wantsSoForaDoExpediente');
    // ⚠️ Em 21/12/2026 a trava virou JANELA POSITIVA: o complemento do
    // expediente dava 113h/semana (madrugada, domingo e sábado inteiros)
    // contra as 24h pedidas. As duas portas têm de consultar a mesma função
    // nova — e este teste existe porque trancar só uma já aconteceu.
    expect(ate).toContain('janelaDaLara');
  });

  it('e o laço de mensagens continua com a dele', async () => {
    const { readFileSync } = await import('fs');
    const path = await import('path');
    const idx = readFileSync(
      path.join(import.meta.dirname, 'index.ts'),
      'utf-8',
    );
    const f = idx.slice(idx.indexOf('function expedienteSegura'));
    const corpo = f.slice(0, f.indexOf('\n}'));
    expect(corpo).toContain('wantsSoForaDoExpediente');
    expect(corpo).toContain('janelaDaLara');
  });
});

describe('a configuração chega mesmo ao código', () => {
  /**
   * ⛔ A trava nasceu morta: `env()` do expediente lê de uma lista FIXA de
   * chaves montada no import, e `FORA_DO_EXPEDIENTE_FOLDERS` não estava nela.
   * Retornava vazio sempre, e a Lara respondeu dentro do expediente por 50
   * minutos em produção — com o `.env` correto e o deploy correto.
   *
   * Teste de leitura do código, porque o de comportamento (`process.env`)
   * PASSAVA: ele setava a variável direto no ambiente, que é o caminho que
   * funciona. O que estava quebrado era o outro, o do arquivo.
   */
  it('a chave está na lista que o expediente lê do .env', async () => {
    const { readFileSync } = await import('fs');
    const path = await import('path');
    const src = readFileSync(
      path.join(import.meta.dirname, 'expediente.ts'),
      'utf-8',
    );
    const lista = src.slice(
      src.indexOf('readEnvFile(['),
      src.indexOf(']);', src.indexOf('readEnvFile([')),
    );
    expect(lista).toContain('FORA_DO_EXPEDIENTE_FOLDERS');
  });
});

// ---------------------------------------------------------------------------
// ⛔ E NENHUM CENÁRIO PODE EXIGIR A FRASE MORTA (26/12/2026).
//
// "Só um instante." foi removida de todos os textos em 10/12/2026 e este
// arquivo já PROIBIA que ela voltasse. Mas dois cenários da suíte continuaram
// EXIGINDO-a — R08 e I02 —, e por isso eram insatisfazíveis por construção:
// para passar, a Lara teria de dizer o que outro teste proíbe.
//
// Eles reprovaram em toda passada desde então e eu li aquilo como defeito da
// Lara. O `checar-gabarito.py` não pegou porque a assinatura dele deixou de
// ser "instante" no mesmo dia em que a frase saiu — a checagem e o defeito
// nasceram na mesma mudança e se cancelaram.
//
// Proibir num lado sem conferir o outro deixa o buraco no meio.
// ---------------------------------------------------------------------------
describe('a suíte não exige a frase proibida', () => {
  it('nenhum cenário espera "Só um instante"', () => {
    const suite = JSON.parse(
      fs.readFileSync(path.resolve('tests/conversas-lara.json'), 'utf-8'),
    ) as {
      cenarios: {
        id: string;
        turnos: { esperado?: string[]; exige?: string[] }[];
      }[];
    };
    const ruins: string[] = [];
    for (const c of suite.cenarios) {
      c.turnos.forEach((t, i) => {
        for (const rx of [...(t.esperado ?? []), ...(t.exige ?? [])]) {
          if (/instante/i.test(rx)) ruins.push(`${c.id} T${i + 1}: ${rx}`);
        }
      });
    }
    expect(ruins).toEqual([]);
  });
});
