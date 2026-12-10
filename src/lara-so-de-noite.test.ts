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
      // Nenhum texto traz número literal; o clínico traz o SLOT.
      expect(/\d{4}[-\s]?\d{4}/.test(texto), nome).toBe(false);
      expect(texto.includes('{telefone_medica}'), nome).toBe(
        nome === 'clinico',
      );
    }
    // O número do texto tem de ser o MESMO que a tabela autoriza — senão a
    // própria guarda bloquearia a resposta.
    // ⛔ O número NÃO está no repositório — ele é público. O template usa o
    // slot e o valor vem da env `TELEFONE_MEDICA`. O que se cobra aqui é que
    // os dois lados continuem concordando: slot no texto, marcador na lista.
    expect(t._telefones_autorizados.dra_marina_profissional).toBe(
      'env:TELEFONE_MEDICA',
    );
    expect(t.intencoes.clinico.textos[0]).toContain('{telefone_medica}');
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
    expect(ate).toContain('dentroDoExpediente');
  });

  it('e o laço de mensagens continua com a dele', async () => {
    const { readFileSync } = await import('fs');
    const path = await import('path');
    const idx = readFileSync(
      path.join(import.meta.dirname, 'index.ts'),
      'utf-8',
    );
    const f = idx.slice(idx.indexOf('function expedienteSegura'));
    expect(f.slice(0, f.indexOf('\n}'))).toContain('wantsSoForaDoExpediente');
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
