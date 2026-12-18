OVERDUE_NOTICE_DAYS = 3


def overdue_notice(loan, days_late):
    if days_late < OVERDUE_NOTICE_DAYS:
        return None
    return f"Loan {loan['isbn']} is {days_late} days overdue"
