"""A identidade que vai ao paciente: a equipe do médico e a clínica.

⛔ POR QUE ISTO EXISTE, e por que agora.

Até 04/12/2026 o nome "Dra. Marina Costa" estava escrito à mão em CINCO
templates, em DUAS pastas de grupo. Funcionava porque só havia uma médica.

Nessa data o Thiago disse que a Lumis vai ter vários médicos, cada um com sua
equipe. Isso muda a natureza do dado: o nome deixa de ser constante do sistema
e passa a ser **atributo do atendimento** — o paciente da Dra. X não pode
receber mensagem assinada pela equipe da Dra. Y.

Este módulo não resolve isso sozinho, e não finge que resolve. O que ele faz é
tirar o nome de cinco lugares e pôr em um, já com o parâmetro no lugar certo.
Quando o segundo médico entrar, a mudança passa a ser "preencher `medico` a
partir do atendimento" nos coletores — e não "achar e editar cinco templates
espalhados", que é o jeito de esquecer um.

De onde virá o nome, quando for a hora: a agenda da CNN devolve
`idPessoaExecutor` em cada agendamento. É esse id que identifica o médico.

⛔ CÓPIA ENTRE PASTAS, igual ao `cnn.py`. O container monta só
`/workspace/group`, então um script de `whatsapp_marina` não importa de
`whatsapp_atendimento-dra-marina`: não há mount comum, logo não há módulo
comum, logo duplica-se o arquivo. Duplicar é aceitável; divergir em silêncio
não — `src/cnn-client-copias.test.ts` cobra que as cópias sejam idênticas.
"""

# A clínica. Uma só, acima de todos os médicos.
CLINICA = "Lumis Oftalmologia"

# Enquanto há uma médica. Vira parâmetro de verdade quando entrar a segunda.
MEDICO_PADRAO = "Dra. Marina Costa"


def assinatura(medico=None):
    """O bloco que fecha toda mensagem a paciente.

        *Equipe Dra. Marina Costa*
        _Lumis Oftalmologia_

    Padrão definido pelo Thiago em 04/12/2026: cada médico assina com a sua
    equipe, e a Lumis fecha embaixo. Um paciente que recebe lembrete de uma
    marca e parabéns de outra, do mesmo número, tem motivo para desconfiar —
    por isso os cinco templates usam esta função, e não texto solto.
    """
    return "*Equipe %s*\n_%s_" % (medico or MEDICO_PADRAO, CLINICA)
