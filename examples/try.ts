import { Actor, configure } from 'nanosaas/common'
import { AgentStatus } from 'openloops/core'
import { createPrAgent } from '../src'

/**
 * Live check against a real repo. Needs MongoDB, a model API key and a GitHub token in .env.
 *
 * Run: npx tsx --env-file=.env examples/try.ts owner/repo 42
 */
async function main() {
    const [repo, number] = process.argv.slice(2)
    if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^\d+$/.test(number ?? '')) {
        throw new Error('usage: npx tsx --env-file=.env examples/try.ts owner/repo 42')
    }

    configure({ appName: 'openloops' })

    const agent = createPrAgent({
        allowedRepos: [repo],
        defaultRepo: repo,
        enableWrites: true, // so you can see the confirmation step; nothing is posted unless you say yes
        getToken: () => process.env.GITHUB_TOKEN,
    })

    // Hand over a profile so openloops does not look the user up in MongoDB.
    const userId = '507f1f77bcf86cd799439011'
    const actor = Actor.fromClaims({ userId }).withProfile({ _id: userId, preferences: {} })

    // The default model is Anthropic. Set MODEL_PROVIDER and MODEL_NAME (for example openai and gpt-6-luna) to use another.
    const options =
        process.env.MODEL_PROVIDER && process.env.MODEL_NAME
            ? ({ modelProvider: process.env.MODEL_PROVIDER, modelName: process.env.MODEL_NAME } as any)
            : undefined

    const first = await agent.run({ input: { message: `Summarize PR ${number} and tell me if anything looks risky.` }, options, actor })
    console.log('\n> Summary\n', first.data?.lastAnswer ?? first.error ?? first.errorCode)
    if (!first.data?._id) return

    const second = await agent.run({
        input: { chatId: String(first.data._id), message: `Comment on PR ${number} saying "Thanks, reviewing this today."` },
        actor,
    })
    console.log('\n> Agent\n', second.data?.lastAnswer ?? second.error ?? second.errorCode)
    console.log('status:', second.data?.state?.status, '(expected: awaiting_user_confirmation)')

    if (second.data?.state?.status === AgentStatus.AWAITING_USER_CONFIRMATION) {
        console.log('Paused for confirmation, as designed. Nothing was posted. To post it, send "yes, go ahead" in the same chat.')
    }
}

main().catch((e) => {
    console.error(e)
    process.exit(1)
})