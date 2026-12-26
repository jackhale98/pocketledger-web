# Getting entries from your bank

PocketLedger can fetch new entries from banks and cards in the US and Canada through
[SimpleFIN Bridge](https://beta-bridge.simplefin.org/). It is optional. SimpleFIN is a
separate company: you sign up with them and pay them (about $15 a year), and you can
switch the access off there at any time. It can read balances and entries, not move money.
It gets them from your banks through another company, MX.

## Connect

1. Sign up at SimpleFIN and add your banks and cards there. PocketLedger never sees your
   bank passwords.
2. Make a **setup token** for a new app and copy it.
3. In PocketLedger: Import → *Connect your bank*, and paste it. A token works once. Every
   device you want to fetch on needs its own.
4. Say which account of your journal each bank account is. Leave one empty to leave it out.
5. Choose the day to start from. About three months is as far back as the first look goes.

New entries are fetched when you open the app, at most every eight hours. *Check now* asks
at once, but banks usually pass on new entries about once a day.

## Together with a partner

Use one SimpleFIN account for both of you, and make a setup token from it for each device.
The bank accounts are already sorted out on the second device, and what one of you has
added is not offered to the other once both have synced. If you both add the same entry
before that, PocketLedger points at the pair so you can delete one.

Two separate SimpleFIN accounts work too. Entries of a joint bank account are then
recognised by account, amount and day: look at the list *Already in your journal* before
you press the button.

## Look through them

* Give each entry a category. *Always* saves a rule, so the next one is sorted for you.
* Entries you typed yourself are recognised by account, amount and date. They are matched,
  not added twice. Choose *Not the same* if it is a coincidence.
* Money moved between two of your accounts becomes one transfer.
* *Never add this one* leaves an entry out for good.
* Under the list you see whether each account ends at your bank's balance.

Nothing is written until you press *Add*, and that is one step to undo.

## What is kept where

| What | Where |
| --- | --- |
| The connection, and entries you haven't dealt with | Only in this browser, with the journal. Never synced or exported |
| Which account is which, categories, what is left out | `import/simplefin.csv.rules` in your journal: ordinary [hledger CSV rules](https://hledger.org/hledger.html#csv) you may edit |
| Which entries came from the bank | A `bank-id:` tag on each posting. Keep it, or the entry is offered again |

Entries from the bank are marked cleared (`*`). Delete the `status *` line in the rules
file if you would rather clear them yourself.
