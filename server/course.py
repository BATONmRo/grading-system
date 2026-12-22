"""Course lessons available for attendance. IDs match grading stages."""
LESSONS = tuple(
    [{'id': f's{i}', 'title': f'Спринт {i}'} for i in range(1, 7)]
    + [{'id': 'equator', 'title': 'Экватор'}, {'id': 'defense', 'title': 'Защита'}]
)
LESSON_TITLES = {lesson['id']: lesson['title'] for lesson in LESSONS}
