import { PrismaClient, ChargingProcess } from '@prisma/client';
import { endOfDay } from 'date-fns';
import inquirer from 'inquirer';
import { parseArgs } from 'node:util';

const prisma = new PrismaClient();

/**
 * Rounds a number to exactly 2 decimal places
 */
function roundToTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Parses a date string in YYYY-MM-DD format
 */
function parseDate(input: string): Date {
  const offset = new Date().getTimezoneOffset();
  const date = new Date(input + 'T00:00:00.000Z');
  if (isNaN(date.getTime())) {
    throw new Error(`Invalid date format: ${input}. Please use YYYY-MM-DD format.`);
  }
  date.setMinutes(date.getMinutes() + offset);
  return date;
}

type Validator = (input: string) => true | string;

interface CliOptions {
  startDate?: string;
  endDate?: string;
  geofenceId?: string;
  totalCost?: string;
}

/**
 * Validates a date string in YYYY-MM-DD format
 */
function validateDate(input: string): true | string {
  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (!dateRegex.test(input)) {
    return 'Please enter a valid date in YYYY-MM-DD format';
  }
  const date = new Date(input + 'T00:00:00.000Z');
  if (isNaN(date.getTime())) {
    return 'Please enter a valid date';
  }
  return true;
}

/**
 * Uses the value passed on the command line if present, otherwise prompts for it
 */
async function resolveInput(
  flag: string,
  provided: string | undefined,
  message: string,
  validate: Validator
): Promise<string> {
  if (provided !== undefined) {
    const result = validate(provided);
    if (result !== true) {
      throw new Error(`--${flag} ${provided}: ${result}`);
    }
    console.log(`${message} ${provided}`);
    return provided;
  }
  const answer = await inquirer.prompt<{ value: string }>([
    { type: 'input', name: 'value', message, validate }
  ]);
  return answer.value;
}

/**
 * Main CLI function
 */
async function main(isDryRun: boolean, options: CliOptions) {
  const isNonInteractive = [options.startDate, options.endDate, options.geofenceId, options.totalCost]
    .every(value => value !== undefined);
  console.log(`\n=== Charging Process Cost Updater ${isDryRun ? '(DRY RUN)' : ''} ===\n`);

  // Step 1: Ask for start date
  const startDateInput = await resolveInput('start-date', options.startDate, 'Enter start date (YYYY-MM-DD):', validateDate);

  // Step 2: Ask for end date
  const endDateInput = await resolveInput('end-date', options.endDate, 'Enter end date (YYYY-MM-DD):', validateDate);

  const startDate = parseDate(startDateInput);
  const endDate = endOfDay(parseDate(endDateInput));
  
  if (startDate > endDate) {
    console.error('\nError: Start date must be before or equal to end date.\n');
    process.exit(1);
  }

  // Step 3: Get geofences from database
  console.log('\nFetching geofences...');
  const geofences = await prisma.geofence.findMany({
    orderBy: { name: 'asc' }
  });

  if (geofences.length === 0) {
    console.error('\nError: No geofences found in the database.\n');
    process.exit(1);
  }

  // Display geofences with their IDs
  console.log('\nAvailable Geofences:');
  geofences.forEach((gf, index) => {
    console.log(`  ${index + 1}. ${gf.name} (ID: ${gf.id})`);
  });

  // Step 4: Ask user to select a geofence
  const geofenceInput = await resolveInput('geofence-id', options.geofenceId, '\nEnter the geofence ID:', (input: string) => {
    const id = parseInt(input, 10);
    if (isNaN(id)) {
      return 'Please enter a valid number';
    }
    if (!geofences.some(gf => gf.id === id)) {
      return 'Please enter a valid geofence ID from the list';
    }
    return true;
  });

  const geofenceId = parseInt(geofenceInput, 10);
  const selectedGeofence = geofences.find(gf => gf.id === geofenceId)!;

  console.log(`\nSelected geofence: ${selectedGeofence.name}`);

  // Step 5: Find charging processes within the date range for the selected geofence
  const chargingProcesses = await prisma.chargingProcess.findMany({
    where: {
      geofenceId: geofenceId,
      startDate: {
        gte: startDate,
        lte: endDate
      },
      chargeEnergyUsed: {
        not: null
      }
    },
    orderBy: {
      id: 'desc'
    },
    include: {
      charges: true
    }
  });

  // Also include processes that started before but ended within the range
  // const overlappingProcesses = await prisma.chargingProcess.findMany({
  //   where: {
  //     geofenceId: geofenceId,
  //     startDate: {
  //       lt: startDate
  //     },
  //     endDate: {
  //       gte: startDate,
  //       lte: endDate
  //     },
  //     chargeEnergyUsed: {
  //       not: null
  //     }
  //   },
  //   include: {
  //     charges: true
  //   }
  // });

  // Combine and deduplicate
  const allProcesses = [...chargingProcesses];
  // for (const proc of overlappingProcesses) {
  //   if (!allProcesses.some(p => p.id === proc.id)) {
  //     allProcesses.push(proc);
  //   }
  // }

  if (allProcesses.length === 0) {
    console.log('\nNo charging processes found for the selected criteria.\n');
    process.exit(0);
  }

  // Calculate total charge energy used
  let totalChargeEnergyUsed = 0;
  for (const process of allProcesses) {
    if (process.chargeEnergyUsed) {
      totalChargeEnergyUsed += Number(process.chargeEnergyUsed);
    }
  }

  console.log(`\nFound ${allProcesses.length} charging process(es)`);
  console.log(`Total Charge Energy Used: ${totalChargeEnergyUsed} kWh`);

  if (totalChargeEnergyUsed === 0) {
    console.log('\nNo charge energy used found. Cannot calculate proportional costs.\n');
    process.exit(1);
  }

  // Step 6: Ask for total cost
  const costInput = await resolveInput('total-cost', options.totalCost, '\nEnter the total cost for this period:', (input: string) => {
    if (input.includes(',')) {
      return 'Please use a dot (.) as decimal separator';
    }
    const cost = parseFloat(input);
    if (isNaN(cost)) {
      return 'Please enter a valid number';
    }
    if (cost < 0) {
      return 'Cost cannot be negative';
    }
    return true;
  });

  const totalCost = parseFloat(costInput);

  console.log(`\nTotal cost entered: $${totalCost.toFixed(2)}`);
  console.log(`${isDryRun ? 'Simulating' : 'Updating'} costs proportionally based on ChargeEnergyUsed...\n`);

  // Step 7: Update each charging process proportionally
  let updatedCount = 0;
  let updatedTotalCost = 0;
  const updatePromises: Promise<ChargingProcess>[] = [];

  for (const process of allProcesses) {
    const chargeEnergyUsed = process.chargeEnergyUsed ? Number(process.chargeEnergyUsed) : 0;

    if (chargeEnergyUsed > 0) {
      // Calculate proportional cost
      const proportion = chargeEnergyUsed / totalChargeEnergyUsed;
      const proportionalCost = roundToTwoDecimals(totalCost * proportion);

      updatedTotalCost += proportionalCost;

      if (!isDryRun) {
        updatePromises.push(
          prisma.chargingProcess.update({
            where: { id: process.id },
            data: { cost: proportionalCost }
          })
        );
      }

      console.log(`  ${process.startDate.toLocaleString()}: ${proportionalCost.toFixed(2)} (${chargeEnergyUsed} kWh, ${(proportion * 100).toFixed(2)}%)`);
      updatedCount++;
    }
  }

  if (!isDryRun) {
    await Promise.all(updatePromises);
  }

  console.log(`\n${isDryRun ? '✓ Simulation completed' : '✓ Successfully updated'} ${updatedCount} charging process(es)\nNew total cost is ${updatedTotalCost.toFixed(2)}`);

  if (isDryRun) {
    console.log('\nTo apply these changes, run (after `pnpm build`):');
    console.log(`  pnpm start --start-date ${startDateInput} --end-date ${endDateInput} --geofence-id ${geofenceId} --total-cost ${totalCost}\n`);
  }

  if (isNonInteractive) {
    return;
  }

  // Ask if user wants to update another range
  const continueAnswer = await inquirer.prompt<{ continue: string }>([
    {
      type: 'list',
      name: 'continue',
      message: 'Do you want to update another range?',
      choices: ['Yes', 'No'],
      default: 'No'
    }
  ]);

  if (continueAnswer.continue === 'Yes') {
    await main(isDryRun, {});
  } else {
    console.log('Goodbye!\n');
  }
}

// Run the CLI
const { values: args } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    'start-date': { type: 'string' },
    'end-date': { type: 'string' },
    'geofence-id': { type: 'string' },
    'total-cost': { type: 'string' }
  }
});

main(args['dry-run'], {
  startDate: args['start-date'],
  endDate: args['end-date'],
  geofenceId: args['geofence-id'],
  totalCost: args['total-cost']
})
  .catch((error) => {
    console.error('\nError:', error.message);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
