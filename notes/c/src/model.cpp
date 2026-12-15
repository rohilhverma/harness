#include "interfaces.hpp"
#include "llama.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <vector>

Inference::Inference(llama_model* loaded_model) : model(loaded_model) {
    auto context_params = llama_context_default_params();
    context_params.n_ctx = 16384;
    // Two sequences share all 16,384 cells instead of splitting them in half.
    context_params.n_seq_max = 2;
    context_params.kv_unified = true;
    context.reset(llama_init_from_model(model, context_params));
    if (!context) {
        throw std::runtime_error("Failed to create context.");
    }
}

void Inference::forget(int sequence) {
    llama_memory_seq_rm(llama_get_memory(context.get()), sequence, -1, -1);
    evaluated.at(sequence).clear();
}

int Inference::release(int sequence) {
    const int released = static_cast<int>(evaluated.at(sequence).size());
    forget(sequence);
    std::cerr << "[sidecar] released sequence=" << sequence << " tokens=" << released << '\n';
    return released;
}

PreparationResult Inference::prefill(const std::vector<PromptSegment>& prompt, int additional_positions, int sequence) {
    auto& history = evaluated.at(sequence);
    const auto* vocab = llama_model_get_vocab(model);
    // Message text stays plain, so control-token text inside it cannot end a turn.
    std::vector<llama_token> prompt_tokens;
    for (const auto& segment : prompt) {
        const int count = -llama_tokenize(
            vocab, segment.text.data(), static_cast<int>(segment.text.size()),
            nullptr, 0, false, segment.special);
        const auto offset = prompt_tokens.size();
        prompt_tokens.resize(offset + count);
        llama_tokenize(vocab, segment.text.data(), static_cast<int>(segment.text.size()),
                       prompt_tokens.data() + offset, count, false, segment.special);
    }
    const int n_prompt = static_cast<int>(prompt_tokens.size());
    if (n_prompt <= 0) {
        throw std::invalid_argument("Prompt produced no tokens.");
    }

    std::cerr << "[sidecar] context capacity=" << llama_n_ctx_seq(context.get())
              << " batch=" << llama_n_batch(context.get())
              << " ubatch=" << llama_n_ubatch(context.get())
              << " prompt_tokens=" << n_prompt << '\n';
    if (static_cast<std::int64_t>(n_prompt) + additional_positions >
        llama_n_ctx_seq(context.get())) {
        throw std::invalid_argument("Prompt and output allowance exceed context capacity.");
    }
    // The other sequence's cache is dropped only when this request needs its cells.
    const int other = 1 - sequence;
    if (static_cast<std::int64_t>(n_prompt) + additional_positions +
        static_cast<std::int64_t>(evaluated.at(other).size()) > llama_n_ctx(context.get())) {
        std::cerr << "[sidecar] evicting sequence=" << other
                  << " tokens=" << evaluated.at(other).size() << " to make room\n";
        forget(other);
    }

    int reused = 0;
    while (reused < n_prompt && reused < static_cast<int>(history.size()) &&
           prompt_tokens[reused] == history[reused]) {
        ++reused;
    }
    // Re-evaluate the final prompt token when every prompt token matches.
    reused = std::min(reused, n_prompt - 1);
    const auto memory = llama_get_memory(context.get());
    if (!llama_memory_seq_rm(memory, sequence, reused, -1)) {
        std::cerr << "[sidecar] prefix removal failed; resetting sequence\n";
        forget(sequence);
        reused = 0;
    }
    std::cerr << "[sidecar] prefix sequence=" << sequence
              << " cached=" << history.size()
              << " reused=" << reused
              << " prefill=" << n_prompt - reused << '\n';
    history.resize(reused);

    const int batch_size = std::min(n_prompt - reused,
        static_cast<int>(llama_n_batch(context.get())));
    std::vector<llama_pos> positions(batch_size);
    std::vector<std::int8_t> request_logits(batch_size);
    llama_seq_id sequence_id = sequence;
    std::vector<llama_seq_id*> sequence_ids(batch_size, &sequence_id);
    std::vector<std::int32_t> sequence_counts(batch_size, 1);
    // The vectors own the explicit batch metadata; every token belongs to this sequence.
    llama_batch batch{};
    batch.pos = positions.data();
    batch.n_seq_id = sequence_counts.data();
    batch.seq_id = sequence_ids.data();
    batch.logits = request_logits.data();

    PreparationResult result;
    result.prompt_tokens = n_prompt;
    result.reused_tokens = reused;
    const auto prefill_started = std::chrono::steady_clock::now();
    for (int offset = reused; offset < n_prompt; offset += batch.n_tokens) {
        batch.n_tokens = std::min(batch_size, n_prompt - offset);
        batch.token = prompt_tokens.data() + offset;
        for (int i = 0; i < batch.n_tokens; ++i) {
            positions[i] = offset + i;
            request_logits[i] = offset + i == n_prompt - 1;
        }
        const int status = llama_decode(context.get(), batch);
        if (status != 0) {
            throw std::runtime_error("Prefill failed at position " + std::to_string(offset) + ": " + std::to_string(status));
        }
        history.insert(history.end(), prompt_tokens.begin() + offset,
                       prompt_tokens.begin() + offset + batch.n_tokens);
        result.prefilled_tokens += batch.n_tokens;
    }

    std::cerr << "[sidecar] prefill ms="
              << std::chrono::duration_cast<std::chrono::milliseconds>(
                  std::chrono::steady_clock::now() - prefill_started).count() << '\n';
    return result;
}

PreparationResult Inference::prepare(const std::vector<PromptSegment>& prompt) try {
    return prefill(prompt, 0, 0);
} catch (...) {
    std::cerr << "[sidecar] preparation failed; clearing cached state\n";
    forget(0);
    throw;
}

GenerationResult Inference::generate(const std::vector<PromptSegment>& prompt, int max_tokens,
                                    float temperature, std::uint32_t seed, int sequence,
                                    const Grammar& grammar) try {
    const auto prepared = prefill(prompt, max_tokens - 1, sequence);
    GenerationResult result;
    result.prompt_tokens = prepared.prompt_tokens;
    result.reused_tokens = prepared.reused_tokens;
    result.prefilled_tokens = prepared.prefilled_tokens;
    result.evaluated_tokens = prepared.prefilled_tokens;
    const auto* vocab = llama_model_get_vocab(model);
    std::unique_ptr<llama_sampler, decltype(&llama_sampler_free)> sampler(
        llama_sampler_chain_init(llama_sampler_chain_default_params()),
        llama_sampler_free);
    // A reply may end its turn but never start another: control tokens other than end-of-generation
    // ones, such as <|im_start|>, are never sampled.
    std::vector<llama_logit_bias> banned;
    for (llama_token token = 0; token < llama_vocab_n_tokens(vocab); ++token) {
        if ((llama_vocab_get_attr(vocab, token) & LLAMA_TOKEN_ATTR_CONTROL) && !llama_vocab_is_eog(vocab, token)) {
            banned.push_back({token, -INFINITY});
        }
    }
    llama_sampler_chain_add(sampler.get(), llama_sampler_init_logit_bias(
        llama_vocab_n_tokens(vocab), static_cast<int32_t>(banned.size()), banned.data()));
    // The grammar is a separate sampler. Applied to the whole vocabulary at every step it cut generation from
    // about 13 to about 4 tokens/s, so a token is sampled first and only checked against the grammar; a
    // rejected token is resampled from the tokens the grammar allows. Both give the same distribution.
    std::unique_ptr<llama_sampler, decltype(&llama_sampler_free)> constrained(nullptr, llama_sampler_free);
    if (!grammar.text.empty()) {
        std::vector<const char*> patterns;
        for (const auto& trigger : grammar.triggers) {
            patterns.push_back(trigger.c_str());
        }
        constrained.reset(llama_sampler_init_grammar_lazy_patterns(
            vocab, grammar.text.c_str(), "root", patterns.data(), patterns.size(), nullptr, 0));
        if (!constrained) {
            throw std::invalid_argument("The grammar could not be parsed.");
        }
    }
    const int n_vocab = llama_vocab_n_tokens(vocab);
    std::vector<llama_token_data> candidates(n_vocab);
    const auto fill = [&]() {
        const float* logits = llama_get_logits_ith(context.get(), -1);
        for (llama_token id = 0; id < n_vocab; ++id) {
            candidates[id] = {id, logits[id], 0.0f};
        }
        return llama_token_data_array{candidates.data(), candidates.size(), -1, false};
    };
    const auto sample = [&]() {
        auto pool = fill();
        llama_sampler_apply(sampler.get(), &pool);
        llama_token token = pool.data[pool.selected].id;
        if (constrained) {
            llama_token_data single{token, 1.0f, 0.0f};
            llama_token_data_array check{&single, 1, -1, false};
            llama_sampler_apply(constrained.get(), &check);
            if (std::isinf(single.logit) && single.logit < 0) {
                // A rejected token is resampled from the 64 likeliest tokens the grammar allows; only when it
                // allows none of them is the whole vocabulary checked. At the harness's temperature of 0.2 the
                // rest of the vocabulary carries almost no probability, and checking all of it cost ~160 ms.
                pool = fill();
                const std::size_t top = std::min<std::size_t>(64, pool.size);
                std::partial_sort(pool.data, pool.data + top, pool.data + pool.size,
                    [](const llama_token_data& a, const llama_token_data& b) { return a.logit > b.logit; });
                std::vector<llama_token_data> likely(pool.data, pool.data + top);
                // Not marked sorted: the grammar sets rejected tokens, the likeliest among them, to -inf, and a
                // sampler told the array is sorted takes the first logit as the largest and picks it anyway.
                llama_token_data_array narrow{likely.data(), likely.size(), -1, false};
                llama_sampler_apply(constrained.get(), &narrow);
                const bool allowed = std::any_of(likely.begin(), likely.end(),
                    [](const llama_token_data& candidate) { return !std::isinf(candidate.logit); });
                if (allowed) {
                    llama_sampler_apply(sampler.get(), &narrow);
                    token = narrow.data[narrow.selected].id;
                } else {
                    pool = fill();
                    llama_sampler_apply(constrained.get(), &pool);
                    llama_sampler_apply(sampler.get(), &pool);
                    token = pool.data[pool.selected].id;
                }
            }
            llama_sampler_accept(constrained.get(), token);
        }
        llama_sampler_accept(sampler.get(), token);
        return token;
    };
    if (temperature == 0) {
        llama_sampler_chain_add(sampler.get(), llama_sampler_init_greedy());
    } else {
        llama_sampler_chain_add(sampler.get(), llama_sampler_init_temp(temperature));
        llama_sampler_chain_add(sampler.get(), llama_sampler_init_dist(seed));
    }

    llama_pos position = prepared.prompt_tokens;
    std::int8_t request_logits = 1;
    llama_seq_id sequence_id = sequence;
    llama_seq_id* sequence_ids = &sequence_id;
    std::int32_t sequence_count = 1;
    llama_batch batch{};
    batch.pos = &position;
    batch.n_seq_id = &sequence_count;
    batch.seq_id = &sequence_ids;
    batch.logits = &request_logits;
    const auto generation_started = std::chrono::steady_clock::now();
    std::int64_t sample_us = 0;
    std::string piece(128, '\0');
    while (result.generated_tokens < max_tokens) {
        llama_synchronize(context.get());
        const auto sample_started = std::chrono::steady_clock::now();
        llama_token token = sample();
        sample_us += std::chrono::duration_cast<std::chrono::microseconds>(
            std::chrono::steady_clock::now() - sample_started).count();
        ++result.generated_tokens;
        if (llama_vocab_is_eog(vocab, token)) {
            result.completion_reason = "eog";
            break;
        }

        int bytes = llama_token_to_piece(
            vocab, token, piece.data(), static_cast<int>(piece.size()), 0, true);
        if (bytes < 0) {
            piece.resize(-bytes);
            bytes = llama_token_to_piece(
                vocab, token, piece.data(), static_cast<int>(piece.size()), 0, true);
        }
        result.text.append(piece.data(), bytes);
        // Returning the final token does not require evaluating it.
        if (result.generated_tokens == max_tokens) {
            break;
        }

        batch.n_tokens = 1;
        batch.token = &token;

        const int status = llama_decode(context.get(), batch);
        if (status != 0) {
            throw std::runtime_error("Decode failed at position " + std::to_string(position) + ": " + std::to_string(status));
        }
        evaluated.at(sequence).push_back(token);
        ++position;
        ++result.evaluated_tokens;
    }
    std::cerr << "[sidecar] generation ms="
              << std::chrono::duration_cast<std::chrono::milliseconds>(
                  std::chrono::steady_clock::now() - generation_started).count()
              << " sequence=" << sequence
              << " reused=" << result.reused_tokens
              << " prefilled=" << result.prefilled_tokens
              << " generated=" << result.generated_tokens
              << " evaluated=" << result.evaluated_tokens
              << " reason=" << result.completion_reason
              << " sample_ms=" << sample_us / 1000 << '\n';
    return result;
} catch (...) {
    std::cerr << "[sidecar] generation failed; clearing cached state\n";
    forget(sequence);
    throw;
}
