// Connects the ask flow to Claude through the official SDK. The tools run in this process, behind the user's permissions.
import Anthropic from '@anthropic-ai/sdk';
import { betaTool } from '@anthropic-ai/sdk/helpers/beta/json-schema';

const failed = (message, cause) => Object.assign(new Error(message, { cause }), { userMessage: message + ' The built-in answer engine wrote this instead.' });

export function claudeModel({ client = new Anthropic(), model = process.env.CLAUDE_MODEL || 'claude-opus-5-6', effort = process.env.CLAUDE_EFFORT || 'medium' } = {}) {
  return async ({ system, messages, tools, onText }) => {
    try {
      const runner = client.beta.messages.toolRunner({
        model, max_tokens: 16000, max_iterations: 6, stream: true,
        betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',   // a declined request is retried on another model
        output_config: { effort },
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        messages, tools: tools.map(t => betaTool({ ...t, run: async input => t.run(input) }))
      });
      let last;
      for await (const stream of runner) {
        let text = '';
        for await (const e of stream) if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') { text += e.delta.text; onText(text); }
        last = await stream.finalMessage();
      }
      if (last.stop_reason === 'refusal') throw failed('Claude declined this question.');
      const answer = last.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
      if (!answer) throw failed('Claude did not finish an answer.');
      return last.stop_reason === 'max_tokens' ? answer + '\n\nThis answer was cut short.' : answer;
    } catch (e) {
      if (e.userMessage) throw e;
      if (e instanceof Anthropic.AuthenticationError) throw failed('The Claude API key was not accepted.', e);
      if (e instanceof Anthropic.RateLimitError) throw failed('Claude is busy right now.', e);
      if (e instanceof Anthropic.APIConnectionError) throw failed('Claude could not be reached.', e);
      throw failed('Claude could not answer just now.', e);
    }
  };
}
