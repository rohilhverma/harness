"""Small text statistics used by the report tool."""


def words(text):
    return text.split(" ")


def word_count(text):
    return len(words(text))


def average_word_length(text):
    found = words(text)
    if not found:
        return 0.0
    return sum(len(word) for word in found) / len(found)
