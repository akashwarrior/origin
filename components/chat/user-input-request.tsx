import { MessageCircleQuestionIcon, TriangleAlertIcon } from 'lucide-react';
import { memo, useState, type SubmitEvent } from 'react';
import { toast } from 'sonner';

import type { UserInputResponse } from '@/ai/tools/request-user-input';
import {
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoiceDescription,
  QuestionnaireChoices,
  QuestionnaireDescription,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireProgress,
  QuestionnaireSubmit,
  QuestionnaireTitle,
} from '@/components/ui/questionnaire';
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace';
import type { ChatPart } from '@/lib/project-chat/activity';
import { errorMessage } from '@/lib/utils';

type UserInputPart = Extract<ChatPart, { type: 'tool-requestUserInput' }>;
export type SubmitUserInput = (
  toolCallId: string,
  output: UserInputResponse,
) => void | PromiseLike<void>;

export const UserInputRequest = memo(function UserInputRequest({
  part,
  busy = false,
  onSubmit,
}: {
  part: UserInputPart;
  busy?: boolean;
  onSubmit?: SubmitUserInput;
}) {
  const [submitting, setSubmitting] = useState(false);

  if (part.state === 'output-available') {
    const count = part.output.answers.length;
    return (
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <MessageCircleQuestionIcon />
            </TraceIcon>
            <TraceTitle>
              Answered {count === 1 ? 'a question' : `${count} questions`}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="flex flex-col gap-1 text-sm">
          {part.output.answers.map(answer => {
            const question = part.input.questions.find(
              item => item.id === answer.questionId,
            );
            const option = question?.options?.find(
              item => item.id === answer.selectedOptionId,
            );
            return (
              <p key={answer.questionId}>
                <span>{question?.header || answer.questionId}:</span>{' '}
                <span className="text-foreground">
                  {answer.text || option?.label || answer.selectedOptionId}
                </span>
              </p>
            );
          })}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    );
  }

  if (part.state !== 'input-available' || !onSubmit) {
    const failed =
      part.state === 'output-error' || part.state === 'output-denied';
    const preparing = part.state === 'input-streaming';
    return (
      <TraceLine status={failed ? 'error' : preparing ? 'running' : undefined}>
        <TraceIcon>
          {failed ? <TriangleAlertIcon /> : <MessageCircleQuestionIcon />}
        </TraceIcon>
        <TraceTitle>
          {failed
            ? 'Could not submit the answer'
            : preparing
              ? 'Preparing a question'
              : 'Question no longer active'}
        </TraceTitle>
      </TraceLine>
    );
  }

  const questions = part.input.questions;
  const disabled = submitting || busy;
  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (disabled) {
      return;
    }
    const fields = Array.from(event.currentTarget.elements).filter(
      (field): field is HTMLInputElement => field instanceof HTMLInputElement,
    );
    const answers = questions.map(({ id: questionId }) => {
      const inputs = fields.filter(field => field.name === questionId);
      const text = inputs.find(input => input.type === 'text')?.value.trim();
      const selectedOptionId = inputs.find(input => input.checked)?.value;
      return text ? { questionId, text } : { questionId, selectedOptionId };
    });
    setSubmitting(true);
    try {
      await onSubmit(part.toolCallId, { answers });
    } catch (error) {
      toast.error(errorMessage(error, 'Failed to submit answer'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Questionnaire
      onSubmit={submit}
      shortcuts="numbers"
      items={questions.map(question => ({
        name: question.id,
        required: true,
        choices: question.options?.map(option => ({ value: option.id })),
      }))}
      className="my-2 rounded-xl border bg-card p-4"
    >
      {questions.length > 1 && <QuestionnaireProgress />}
      {questions.map(question => (
        <QuestionnaireItem
          key={question.id}
          name={question.id}
          required
          disabled={disabled}
        >
          <QuestionnaireTitle>{question.question}</QuestionnaireTitle>
          <QuestionnaireDescription>{question.header}</QuestionnaireDescription>
          {question.options && (
            <QuestionnaireChoices>
              {question.options.map(option => (
                <QuestionnaireChoice key={option.id} value={option.id}>
                  {option.label}
                  {option.description && (
                    <QuestionnaireChoiceDescription>
                      {option.description}
                    </QuestionnaireChoiceDescription>
                  )}
                </QuestionnaireChoice>
              ))}
            </QuestionnaireChoices>
          )}
          {question.allowFreeText && (
            <QuestionnaireInput
              maxLength={2000}
              placeholder={
                question.options
                  ? 'Or describe another choice…'
                  : 'Your answer…'
              }
            />
          )}
        </QuestionnaireItem>
      ))}
      <QuestionnaireActions>
        <span />
        {questions.length > 1 && <QuestionnairePrevious />}
        {questions.length > 1 && <QuestionnaireNext />}
        <QuestionnaireSubmit disabled={disabled}>
          {submitting ? 'Submitting…' : 'Continue'}
        </QuestionnaireSubmit>
      </QuestionnaireActions>
    </Questionnaire>
  );
});
